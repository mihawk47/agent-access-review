import { findClis, findImage, unsafeSettings } from '../catalog.js';
import { classify, grant, makeAgent, plural, summarizeUsage, withRuns } from '../model.js';
import { resolveOwner } from '../owners.js';
import { arr, isForgeToken, isModelKey, isObj, lineOf, looksSecret, parseYaml, str, uniq } from '../util.js';

const CI = 'bitbucket-pipelines.yml';
const varRefs = (t) => uniq([...str(t).matchAll(/\$\{?([A-Za-z_]\w*)/g)].map((m) => m[1]));
const isCredential = (v) => v.secured || looksSecret(v.key);

function scriptOf(step) {
  return arr(step?.script).map((s) => (isObj(s) ? str(s.pipe || s.agent || '') : str(s))).join('\n');
}

function walkSteps(node, trigger, out) {
  for (const item of arr(node)) {
    if (!isObj(item)) continue;
    if (item.step) out.push({ trigger, step: item.step });
    if (item.parallel) walkSteps(isObj(item.parallel) ? item.parallel.steps : item.parallel, trigger, out);
    if (item.stage) walkSteps(item.stage.steps, trigger, out);
  }
}

/** Steps declared in bitbucket-pipelines.yml, with the trigger that starts them. */
export function pipelineSteps(doc) {
  const p = isObj(doc?.pipelines) ? doc.pipelines : {};
  const out = [];
  walkSteps(p.default, 'default', out);
  for (const [name, steps] of Object.entries(isObj(p.branches) ? p.branches : {})) walkSteps(steps, `branch:${name}`, out);
  for (const [name, steps] of Object.entries(isObj(p.tags) ? p.tags : {})) walkSteps(steps, `tag:${name}`, out);
  for (const [name, steps] of Object.entries(isObj(p.bookmarks) ? p.bookmarks : {})) walkSteps(steps, `bookmark:${name}`, out);
  for (const [name, steps] of Object.entries(isObj(p['pull-requests']) ? p['pull-requests'] : {})) walkSteps(steps, `pull-request:${name}`, out);
  for (const [name, steps] of Object.entries(isObj(p.custom) ? p.custom : {})) walkSteps(steps, `custom:${name}`, out);
  return out;
}

function agentOf(step, agents) {
  const script = scriptOf(step);
  const named = /(?:^|\n)\s*agent:\s*([A-Za-z0-9._-]+)/.exec(script)?.[1] || (isObj(step.script) ? null : null);
  const fromLine = arr(step.script).map((s) => (typeof s === 'string' ? /^\s*agent:\s*(\S+)/.exec(s)?.[1] : isObj(s) ? s.agent : null)).find(Boolean);
  const id = fromLine || named;
  if (id) {
    const def = agents[id] || {};
    return { vendor: def.provider ? String(def.provider) : 'Bitbucket agent', agent: id, script, unsafe: unsafeSettings(str(def.prompt || '') + ' ' + script, { toolList: false }) };
  }
  const clis = findClis(script);
  if (clis.length) return { vendor: uniq(clis.map((c) => c.vendor)).join(', '), script, unsafe: uniq(clis.flatMap((c) => unsafeSettings(c.args, { toolList: false }))) };
  const img = findImage(isObj(step.image) ? step.image.name : step.image);
  if (img) return { vendor: img, script, unsafe: [] };
  return null;
}

function scopesOf(step) {
  return arr(step?.auth?.system?.scopes).map(str);
}

function varsFor(snap, repo, step) {
  const workspace = arr(snap.org?.workspaceVariables).map((v) => ({ ...v, scope: 'workspace', owner: snap.scope }));
  const own = arr(repo.variables).map((v) => ({ ...v, scope: 'repository', owner: repo.name }));
  const envName = str(step.deployment);
  const env = envName ? arr(repo.environments?.[envName]).map((v) => ({ ...v, scope: 'deployment', owner: `${repo.name}:${envName}` })) : [];
  return [...env, ...own, ...workspace];
}

function triggersOf(repo, trigger, script) {
  const open = repo.private === false || repo.private == null;
  const pr = trigger.startsWith('pull-request');
  const readsPr = /BITBUCKET_PR_|pull request|review/i.test(script);
  const t = { event: trigger, who: 'People who can run pipelines', exposure: 'members', privileged: true, detail: '' };
  if (trigger === 'default' || trigger.startsWith('branch:') || trigger.startsWith('tag:')) t.who = 'People who can push';
  if (trigger.startsWith('custom:')) t.who = 'People who can run a custom pipeline';
  if (pr) {
    t.who = open ? 'Anyone who can open a pull request' : 'People who can open a pull request';
    if (open && (readsPr || repo.forkPipelines !== false)) {
      t.exposure = repo.forkPipelines === false && !readsPr ? 'members' : 'outsider-input';
      t.detail = [
        repo.forkPipelines ? 'Fork pull request pipelines can run in this repository.' : repo.forkPipelines === false ? '' : 'Whether fork pipelines run here is unknown.',
        readsPr ? 'The step reads pull request text that outsiders can write.' : '',
      ].filter(Boolean).join(' ');
    }
  }
  return [t];
}

function analyzeStep(snap, repo, item, agents) {
  const step = item.step;
  const found = agentOf(step, agents);
  if (!found) return null;
  const name = str(step.name) || found.agent || 'agent step';
  const history = repo.history;
  const status = history?.status || 'unavailable';
  const runs = status === 'unavailable' ? [] : arr(history.runs).filter((r) => !r.steps || r.steps.some((s) => s.name === name || s.name === found.agent));
  const scopes = scopesOf(step);
  const write = scopes.some((s) => s.startsWith('write:'));
  const grants = [];
  const notes = [];
  if (found.agent) notes.push(`Runs the Pipelines agent "${found.agent}".`);
  grants.push(withRuns(grant({
    kind: 'permission', name: 'repository', level: write ? 'write' : scopes.length ? 'scoped' : 'read', write, via: 'Pipelines OAuth token',
    ...classify(status, write ? runs : [], write ? [] : runs, { usedText: `Write scopes were available in ${plural(runs.length, 'run')}.`, unusedText: 'The step did not run in the window.', possibleText: 'The step token can read the repository.' }),
  }), write ? runs : [], write ? [] : runs));
  if (scopes.length) notes.push(`Declared scopes: ${scopes.join(', ')}.`);
  else notes.push('No auth.system.scopes are declared, so the step keeps the default repository read token.');

  const refs = new Set(varRefs([found.script, JSON.stringify(step), str(agents[found.agent]?.prompt)]));
  const seen = new Set();
  for (const v of varsFor(snap, repo, step)) {
    if (seen.has(v.key)) continue;
    seen.add(v.key);
    const referenced = refs.has(v.key) || (isModelKey(v.key) && found.vendor);
    if (!referenced && !isCredential(v)) continue;
    const c = referenced
      ? classify(status, runs, [], { usedText: `Available in ${plural(runs.length, 'run')}.`, unusedText: 'The step did not run in the window.' })
      : classify(status, [], runs, { possibleText: `Not referenced, but Pipelines injects repository and workspace variables into ${plural(runs.length, 'run')}.`, unusedText: 'The step did not run in the window.' });
    const g = grant({ kind: 'secret', name: v.key, scope: v.scope, sharedKey: `${v.owner}:${v.key}`, referenced, secured: Boolean(v.secured), write: isForgeToken(v.key), forgeToken: isForgeToken(v.key), ...c });
    if (!referenced && c.usage === 'possibly-used' && status === 'complete') g.inferable = true;
    grants.push(withRuns(g, referenced ? runs : [], referenced ? [] : runs));
  }
  if (repo.variables == null) notes.push('Repository variables could not be read.');

  const raw = repo.files?.[CI];
  return makeAgent({
    platform: 'bitbucket', kind: 'pipeline-step', key: `${item.trigger}:${name}`, name, vendor: found.vendor,
    repo: repo.name, path: CI, line: lineOf(raw, name),
    url: repo.url ? `${repo.url}/src/${repo.defaultBranch}/${CI}` : null,
    owner: resolveOwner(repo, CI, 'bitbucket'),
    identity: 'Short-lived Pipelines OAuth token, scoped to this repository',
    coverage: { scope: 'single', repos: [repo.name], note: 'The step token cannot reach other repositories.' },
    triggers: triggersOf(repo, item.trigger, found.script),
    grants, usage: summarizeUsage(history, runs), weakenedSafeguards: found.unsafe, notes,
    target: { job: name },
  });
}

export function analyzeBitbucket(snap) {
  const agents = [];
  const consumers = [];
  const gaps = [];
  for (const repo of snap.repos) {
    const text = repo.files?.[CI];
    if (!text) continue;
    let doc;
    try { doc = parseYaml(text); } catch (e) { gaps.push({ scope: repo.name, what: CI, reason: `Could not parse: ${e.message}` }); continue; }
    const defs = isObj(doc?.definitions?.agents) ? doc.definitions.agents : {};
    for (const item of pipelineSteps(doc)) {
      const agent = analyzeStep(snap, repo, item, defs);
      if (agent) agents.push(agent);
      const script = scriptOf(item.step);
      for (const key of varRefs(script)) {
        if (looksSecret(key)) consumers.push({ sharedKey: `${repo.name}:${key}`, consumer: `${repo.name}/${CI}#${str(item.step.name) || item.trigger}` });
      }
    }
  }
  return { agents, consumers, gaps };
}

export const isBitbucketCi = (p) => p === CI;
