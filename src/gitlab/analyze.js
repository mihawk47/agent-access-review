import { findClis, findImage, unsafeSettings } from '../catalog.js';
import { classify, grant, makeAgent, plural, summarizeUsage, withRuns } from '../model.js';
import { resolveOwner } from '../owners.js';
import { arr, isForgeToken, isModelKey, isObj, lineOf, looksSecret, parseYaml, str, truthy, uniq, wildMatch } from '../util.js';
import { imageOf, isManual, jobsOf, loadConfig, scriptText, sourcesFor, templateFor } from './config.js';

export const isFlowFile = (p) => /^\.gitlab\/duo\/flows\/.+\.ya?ml$/.test(p);
export const ROLES = { 5: 'Minimal access', 10: 'Guest', 15: 'Planner', 20: 'Reporter', 25: 'Security Manager', 30: 'Developer', 40: 'Maintainer', 50: 'Owner' };
export const EVENTS = ['mention', 'assign', 'assign_reviewer', 'pipeline_hooks', 'merge_request_ready', 'merge_request_code_conflict', 'merge_request', 'work_item', 'commit_to_default_branch', 'scheduled', 'security_policy', 'merge_request_hooks', 'issue_hooks', 'note_hooks', 'wiki_page_hooks'];

const varRefs = (t) => uniq([...str(t).matchAll(/\$\{?([A-Za-z_]\w*)/g)].map((m) => m[1]));
const IMPLICIT = { 'Claude Code': /^(ANTHROPIC_|CLAUDE_)/, Codex: /^(OPENAI_|CODEX_)/, 'Gemini CLI': /^(GEMINI_|GOOGLE_API_KEY)/, Cursor: /^CURSOR_/, Aider: /^(OPENAI_|ANTHROPIC_)/, 'Copilot CLI': /^COPILOT_/, Amp: /^AMP_/, 'PR-Agent': /^(OPENAI|GITLAB)[_.]/, 'Amazon Q': /^AWS_/ };

const isCredential = (v) => v.masked || v.hidden || looksSecret(v.key);

/** All CI/CD variables visible to a project, most specific first. */
function projectVars(snap, repo) {
  const own = arr(repo.variables).map((v) => ({ ...v, scope: 'project', owner: repo.name }));
  const groups = arr(snap.org?.groupVariables).filter((g) => repo.name.startsWith(g.group + '/')).sort((a, b) => b.group.length - a.group.length);
  const instance = arr(snap.org?.instanceVariables).map((v) => ({ ...v, scope: 'instance', owner: snap.scope }));
  return [...own, ...groups.flatMap((g) => arr(g.variables).map((v) => ({ ...v, scope: 'group', owner: g.group }))), ...instance];
}
const varsKnown = (snap, repo) => Array.isArray(repo.variables) && arr(snap.org?.groupVariables).filter((g) => repo.name.startsWith(g.group + '/')).every((g) => Array.isArray(g.variables))
  && (snap.org?.instanceVariables === undefined || Array.isArray(snap.org.instanceVariables));

function inScope(v, env) {
  const s = v.environment_scope || '*';
  if (s === '*') return true;
  if (!env) return false;
  return env.includes('$') || wildMatch(s, env);
}

/** true / false / null */
function refProtected(repo, run) {
  if (run.event === 'merge_request_event' || /^refs\/merge-requests\//.test(run.ref || '')) {
    return repo.settings?.protectMrPipelines === false ? false : null;
  }
  const list = run.tag ? repo.protectedTags : repo.protectedBranches;
  if (!Array.isArray(list) || !run.ref) return null;
  return list.some((p) => wildMatch(p, run.ref));
}

export function loadRepoConfig(repo) {
  const path = repo.ciPath || '.gitlab-ci.yml';
  if (repo.mergedCi) {
    const doc = parseYaml(repo.mergedCi);
    return { path, doc: isObj(doc) ? doc : {}, unresolved: [], merged: true };
  }
  if (repo.files?.[path] == null) return { path, doc: {}, unresolved: [], merged: false };
  return { path, ...loadConfig(path, repo.files), merged: false };
}

function detect(j, repo) {
  const clis = findClis(j.script);
  if (clis.length) return { vendor: uniq(clis.map((c) => c.vendor)).join(', '), unsafe: uniq(clis.flatMap((c) => unsafeSettings(c.args, { toolList: false }))), how: 'command' };
  for (const [file, text] of Object.entries(repo.files || {})) {
    if (!/\.(sh|bash)$/.test(file) || !j.script.includes(file)) continue;
    const inner = findClis(text);
    if (inner.length) return { vendor: inner[0].vendor, unsafe: uniq(inner.flatMap((c) => unsafeSettings(c.args, { toolList: false }))), how: `script ${file}`, extra: text };
  }
  const img = findImage(j.image);
  if (img) return { vendor: img, unsafe: [], how: `image ${j.image}` };
  return null;
}

/** Agent jobs in a project's CI config. */
export function findAgentJobs(snap, repo) {
  const cfg = loadRepoConfig(repo);
  const jobs = jobsOf(cfg.doc);
  const found = [];
  for (const j of jobs) { const d = detect(j, repo); if (d) found.push({ ...j, ...d, sources: sourcesFor(j.job, cfg.doc.workflow) }); }
  const keys = new Set(projectVars(snap, repo).map((v) => v.key));
  const known = varsKnown(snap, repo);
  for (const inc of cfg.unresolved) {
    const t = templateFor(inc);
    if (!t) continue;
    for (const [name, vendor, creds, sources, tokens] of t.jobs) {
      if (found.some((f) => f.name === name)) continue;
      if (known && !creds.some((c) => keys.has(c))) continue;
      const tok = tokens.find((k) => keys.has(k));
      found.push({ name, vendor, job: {}, script: '', vars: {}, env: '', image: '', unsafe: [], sources, how: `template ${t.project}/${inc.file}`, template: true, refs: [...creds.filter((c) => keys.has(c)), ...(tok ? [tok] : [])] });
    }
  }
  return { cfg, jobs, found };
}

const jobMatches = (recorded, name) => recorded === name || recorded.startsWith(`${name}: [`) || new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\d+/\\d+$`).test(recorded);

const SOURCE_WHO = {
  push: 'Anyone who can push to the branch', web: 'Developers and above', api: 'Developers and above, through the API',
  trigger: 'Holders of a pipeline trigger token', schedule: 'A pipeline schedule', merge_request_event: 'Developers and above on a merge request',
  pipeline: 'Upstream pipelines', parent_pipeline: 'A parent pipeline', external_pull_request_event: 'Pull requests on an external repository',
};

function ciTriggers(repo, j, text) {
  const open = repo.visibility === 'public' || repo.visibility === 'internal' || repo.visibility == null;
  const manual = isManual(j.job);
  const readsMr = /CI_MERGE_REQUEST_(TITLE|DESCRIPTION|SOURCE_BRANCH_NAME)|glab\s+(mr|issue)|merge_requests|review/i.test(text) || j.template || j.how.startsWith('image');
  const readsFlow = /AI_FLOW_(INPUT|CONTEXT)/.test(text);
  const forkInParent = repo.settings?.forkPipelinesInParent;
  return j.sources.map((event) => {
    const t = { event, who: SOURCE_WHO[event] || event, exposure: 'members', privileged: true, detail: manual ? 'Manual job: someone must start it.' : '' };
    const notes = t.detail ? [t.detail] : [];
    if (event === 'merge_request_event' && open) {
      if (forkInParent !== false) notes.push(forkInParent ? 'A member can run fork pipelines in this project, where they receive unprotected variables.' : 'Whether fork pipelines may run in this project is unknown.');
      if (readsMr || forkInParent !== false) { t.exposure = 'outsider-input'; notes.push('Outsiders can write the merge request content.'); }
    }
    if (event === 'external_pull_request_event' && open) t.exposure = 'outsider-input';
    if (readsFlow && ['api', 'trigger', 'web', 'pipeline'].includes(event)) {
      t.exposure = open ? 'outsider-input' : 'members';
      notes.push('The prompt comes from AI_FLOW_INPUT, usually forwarded from comments by an external listener.');
    }
    t.detail = notes.join(' ');
    return t;
  });
}

function tokenInfo(snap, repo, name) {
  const norm = (s) => str(s).toLowerCase().replace(/[^a-z0-9]/g, '');
  const all = [...arr(repo.accessTokens).map((t) => ({ ...t, where: repo.name })), ...arr(snap.org?.accessTokens)];
  return all.find((t) => norm(t.name) === norm(name)) || null;
}

function varGrant(v, extra) {
  return grant({ kind: 'secret', name: v.key, scope: v.scope, sharedKey: `${v.owner}:${v.key}`, protected: Boolean(v.protected), masked: Boolean(v.masked), envScope: v.environment_scope || '*', ...extra });
}

function analyzeCiJob(snap, repo, j, cfg) {
  const history = repo.history;
  const status = history?.status || 'unavailable';
  const runs = status === 'unavailable' ? [] : arr(history.runs).filter((r) => jobMatches(r.job, j.name));
  const text = [j.script, JSON.stringify(j.job.variables || {}), j.extra || '', JSON.stringify(j.job.secrets || {})].join('\n');
  const refs = new Set([...varRefs(text), ...(j.refs || [])]);
  for (const [k, v] of Object.entries(j.vars)) if (refs.has(k)) varRefs(v).forEach((r) => refs.add(r));
  const implicit = (k) => (IMPLICIT[j.vendor]?.test(k) && isModelKey(k)) || (/\bglab\b|mcp__gitlab|gitlab-mcp/.test(text) && /^(GITLAB_TOKEN|GITLAB_ACCESS_TOKEN|OAUTH_TOKEN)$/.test(k));
  const grants = [];
  const notes = [`Detected from ${j.how}.`];

  const push = repo.settings?.jobTokenPush;
  const pushes = /\bgit\s+(?:-[cC]\s+\S+\s+)*push\b/.test(text);
  grants.push(withRuns(grant({
    kind: 'permission', name: 'repository', level: push ? 'write' : push === false ? 'read' : 'unknown', write: push !== false, via: 'CI_JOB_TOKEN', fixed: true,
    ...(push === false ? { usage: 'n/a', evidence: 'Pushing with CI_JOB_TOKEN is disabled for this project.' }
      : push == null ? { usage: 'unknown', evidence: 'Could not read whether CI_JOB_TOKEN may push.' }
        : classify(status, pushes ? runs : [], pushes ? [] : runs, { unusedText: 'The job did not run in the window.' })),
  }), pushes ? runs : [], pushes ? [] : runs));

  const seen = new Set();
  let identity = 'CI_JOB_TOKEN (acts with at most the triggering user\'s access)';
  let coverage = { scope: 'single', repos: [repo.name], note: 'CI_JOB_TOKEN can also reach projects that allowlist this one.' };
  for (const v of projectVars(snap, repo)) {
    if (seen.has(v.key) || !inScope(v, j.env)) continue;
    seen.add(v.key);
    const referenced = refs.has(v.key) || implicit(v.key);
    if (!referenced && !isCredential(v)) continue;
    const exposed = v.protected ? runs.filter((r) => refProtected(repo, r) !== false) : runs;
    const extra = { referenced };
    let c;
    if (referenced) c = classify(status, exposed, [], { usedText: `Referenced by the job and available in ${plural(exposed.length, 'run')}.`, unusedText: runs.length ? 'Protected variable; no run was on a protected ref.' : 'The job did not run in the window.' });
    else c = { ...classify(status, [], exposed, { possibleText: `Not referenced in the job, but GitLab injects it into ${plural(exposed.length, 'run')}.`, unusedText: runs.length ? 'Protected variable; no run was on a protected ref.' : 'The job did not run in the window.' }) };
    if (referenced && isForgeToken(v.key)) {
      const tok = tokenInfo(snap, repo, v.key);
      const write = tok ? tok.accessLevel >= 30 && arr(tok.scopes).some((s) => s === 'api' || s === 'write_repository') : true;
      Object.assign(extra, { write, forgeToken: true, level: tok ? `${ROLES[tok.accessLevel] || tok.accessLevel} (${arr(tok.scopes).join(', ')})` : 'unknown scope' });
      identity = `${v.key}${tok ? ` (access token "${tok.name}")` : ''}`;
      coverage = tok ? { scope: tok.where === repo.name ? 'single' : 'group', repos: tok.where === repo.name ? [repo.name] : snap.repos.filter((r) => r.name.startsWith(tok.where + '/')).map((r) => r.name), note: null }
        : { scope: 'unknown', repos: [repo.name], note: `Reach depends on the owner of ${v.key}.` };
    }
    const g = varGrant(v, { ...extra, ...c });
    if (!referenced && c.usage === 'possibly-used' && status === 'complete' && !j.template) g.inferable = true;
    grants.push(withRuns(g, referenced ? exposed : [], referenced ? [] : exposed));
  }
  if (!varsKnown(snap, repo)) {
    notes.push('Some CI/CD variables could not be read, so the credentials listed here may be incomplete.');
    for (const k of refs) {
      if (seen.has(k) || k in j.vars || /^(CI_|GITLAB_USER|AI_FLOW_)/.test(k) || !looksSecret(k)) continue;
      grants.push(withRuns(grant({ kind: 'secret', name: k, scope: 'unknown', sharedKey: `${repo.name}:${k}`, referenced: true, write: isForgeToken(k), forgeToken: isForgeToken(k), ...classify(status, runs, []) }), runs));
    }
  }
  for (const [name, t] of Object.entries(isObj(j.job.id_tokens) ? j.job.id_tokens : {})) {
    const ref = refs.has(name) || isObj(j.job.secrets);
    grants.push(withRuns(grant({ kind: 'oidc', name, level: `aud: ${arr(t?.aud).join(', ')}`, write: true, ...classify(status, ref ? runs : [], ref ? [] : runs) }), ref ? runs : [], ref ? [] : runs));
  }
  for (const name of Object.keys(isObj(j.job.secrets) ? j.job.secrets : {})) {
    grants.push(withRuns(grant({ kind: 'secret', name, scope: 'external', sharedKey: `${repo.name}:external:${name}`, referenced: true, ...classify(status, runs, []) }), runs));
  }

  const triggers = ciTriggers(repo, j, text);
  for (const t of triggers) {
    const r = runs.filter((x) => x.event === t.event);
    Object.assign(t, classify(status, r, [], { usedText: plural(r.length, 'run'), unusedText: 'No runs' }));
    if (runs.some((x) => !x.event) && t.usage === 'unused') Object.assign(t, { usage: 'unknown', evidence: 'Some runs have no recorded source' });
  }
  if (j.template) notes.push('The template body was not available; its behavior comes from the published documentation.');
  if (cfg.unresolved.some((i) => !templateFor(i) && !i.template)) notes.push('Some included CI files could not be resolved.');

  const raw = repo.files?.[cfg.path];
  return makeAgent({
    platform: 'gitlab', kind: 'ci-job', key: j.name, name: j.name, vendor: j.vendor,
    repo: repo.name, path: cfg.path, line: lineOf(raw, `${j.name}:`),
    url: repo.url ? `${repo.url}/-/blob/${repo.defaultBranch}/${cfg.path}` : null,
    owner: resolveOwner(repo, cfg.path, 'gitlab'),
    identity, coverage, triggers, grants,
    environment: j.env ? { name: j.env, protected: Array.isArray(repo.protectedEnvironments) ? repo.protectedEnvironments.includes(j.env) : null } : null,
    usage: summarizeUsage(history, runs), weakenedSafeguards: j.unsafe, notes,
    target: { job: j.name, allRunsProtected: runs.length > 0 && runs.every((r) => refProtected(repo, r) === true) },
  });
}

// ---------- GitLab Duo ----------

function flowConfig(text) {
  try { const d = text ? parseYaml(text) : null; return isObj(d) ? d : null; } catch { return null; }
}

function duoAgents(snap, repo) {
  const duo = repo.duo || {};
  const items = [];
  const byId = new Map();
  for (const c of arr(duo.configured)) {
    if (c.enabled === false || !['FLOW', 'THIRD_PARTY_FLOW'].includes(c.type)) continue;
    const it = { key: `duo-${c.id}`, name: c.name, type: c.type, foundational: c.foundational, account: c.serviceAccount, definition: c.definition, creator: c.createdBy, flowVars: c.variables, triggers: [] };
    byId.set(c.id, it); items.push(it);
  }
  for (const t of arr(duo.triggers)) {
    if (t.active === false) continue;
    let it = t.consumerId && byId.get(t.consumerId);
    if (!it) {
      const c = t.consumer || {};
      it = { key: `duo-${t.consumerId || t.id}`, name: c.name || t.description || t.configPath || 'Duo flow', type: c.type || (t.configPath ? 'THIRD_PARTY_FLOW' : 'FLOW'), foundational: c.foundational, account: t.user || c.serviceAccount, definition: c.definition, creator: c.createdBy, flowVars: c.variables, path: t.configPath, triggers: [] };
      if (t.consumerId) byId.set(t.consumerId, it);
      items.push(it);
    }
    it.path ||= t.configPath;
    it.account ||= t.user;
    it.triggers.push(t);
  }
  for (const p of Object.keys(repo.files || {}).filter(isFlowFile)) {
    if (!items.some((i) => i.path === p)) items.push({ key: `duo-${p}`, name: p.split('/').pop().replace(/\.ya?ml$/, ''), type: 'THIRD_PARTY_FLOW', path: p, triggers: [], orphan: true });
  }

  const open = repo.visibility !== 'private';
  return items.map((it) => {
    const external = it.type === 'THIRD_PARTY_FLOW';
    const cfg = flowConfig((it.path && repo.files?.[it.path]) || it.definition);
    const cmds = scriptText(cfg?.commands);
    const cli = findClis(cmds)[0];
    const histories = it.triggers.map((t) => t.history);
    let history = null;
    if (histories.length) {
      const sts = histories.map((h) => h?.status || 'unavailable');
      history = { status: sts.every((s) => s === 'complete') ? 'complete' : sts.every((s) => s === 'unavailable') ? 'unavailable' : 'partial', note: histories.find((h) => h?.note)?.note };
    }
    const status = history?.status || 'unavailable';
    const runs = histories.flatMap((h) => arr(h?.runs));
    const level = repo.members?.[it.account];
    const grants = [];
    const write = level == null || level >= 30;
    grants.push(withRuns(grant({
      kind: 'permission', name: 'project role', level: level ? ROLES[level] || String(level) : 'Developer (assumed)', write, via: it.account || 'service account', fixed: true,
      ...classify(status, [], runs, { possibleText: `Available in ${plural(runs.length, 'session')}.`, unusedText: 'No sessions in the window.' }),
    }), [], runs));
    const declared = external ? (Array.isArray(cfg?.variables) ? cfg.variables.map(str) : Object.keys(isObj(cfg?.variables) ? cfg.variables : {})) : [];
    const vars = projectVars(snap, repo);
    for (const k of declared) {
      const v = vars.find((x) => x.key === k);
      if (!looksSecret(k) && !(v && isCredential(v))) continue;
      const c = classify(status, runs, [], { usedText: `Passed to ${plural(runs.length, 'session')}.` });
      grants.push(withRuns(v ? varGrant(v, { referenced: true, ...c }) : grant({ kind: 'secret', name: k, scope: varsKnown(snap, repo) ? 'missing' : 'unknown', sharedKey: `${repo.name}:${k}`, referenced: true, ...c }), runs));
    }
    for (const k of arr(it.flowVars)) grants.push(withRuns(grant({ kind: 'secret', name: k, scope: 'flow', sharedKey: `${repo.name}:${it.key}:${k}`, referenced: true, ...classify(status, runs, []) }), runs));
    for (const [name, t] of Object.entries(isObj(cfg?.id_tokens) ? cfg.id_tokens : {})) {
      grants.push(withRuns(grant({ kind: 'oidc', name, level: `aud: ${arr(t?.aud).join(', ')}`, write: true, ...classify(status, runs, []) }), runs));
    }
    const events = uniq(it.triggers.flatMap((t) => arr(t.events).map((e) => (typeof e === 'number' ? EVENTS[e] || `event ${e}` : e))));
    const triggers = events.map((event) => {
      const quiet = ['commit_to_default_branch', 'scheduled', 'security_policy'].includes(event);
      const auto = !['mention', 'assign', 'assign_reviewer'].includes(event);
      return { event, who: auto ? 'Runs automatically on this event' : 'Developers and above', exposure: open && !quiet ? 'outsider-input' : 'members', privileged: true, detail: open && !quiet ? 'Issues and merge requests can contain text written by outsiders.' : '' };
    });
    if (!triggers.length) triggers.push({ event: it.orphan ? 'unknown' : 'manual', who: it.orphan ? 'Unknown' : 'Developers and above', exposure: it.orphan ? 'unknown' : 'members', privileged: true, detail: it.orphan ? 'No trigger for this file was found.' : '' });

    let owner = resolveOwner(repo, it.path || '.gitlab/duo/flows/x', 'gitlab');
    if (owner.source !== 'codeowners' && it.creator) owner = { owners: [it.creator], source: 'creator' };
    const shared = it.account ? snap.repos.filter((r) => r.members?.[it.account] || arr(r.duo?.triggers).some((t) => t.user === it.account) || arr(r.duo?.configured).some((c) => c.serviceAccount === it.account)).map((r) => r.name) : [repo.name];
    const notes = ['Runs with a composite identity: the overlap of the service account\'s and the triggering user\'s access.'];
    if (external) notes.push('External agent: GitLab\'s prompt scanning does not apply, and only declared CI/CD variables are passed in.');
    if (external && !cfg) notes.push('The agent configuration could not be read.');
    if (truthy(cfg?.injectGatewayToken)) notes.push('Uses GitLab-managed model credentials.');
    if (it.orphan) notes.push(duo.available ? 'This configuration file has no active trigger.' : 'Triggers could not be read, so it is unknown whether this agent is active.');
    return makeAgent({
      platform: 'gitlab', kind: external ? 'duo-external' : 'duo-flow', key: it.key, name: it.name,
      vendor: cli?.vendor || findImage(imageOf(cfg?.image)) || (external ? it.name : 'GitLab Duo'),
      repo: repo.name, path: it.path || null,
      url: repo.url ? (it.path ? `${repo.url}/-/blob/${repo.defaultBranch}/${it.path}` : `${repo.url}/-/automate/agents`) : null,
      owner, identity: it.account ? `@${it.account} (service account)` : 'Service account (unknown)',
      coverage: { scope: shared.length > 1 ? 'selected' : 'single', repos: shared.length ? shared : [repo.name], note: null },
      triggers, grants, usage: summarizeUsage(history, runs),
      weakenedSafeguards: cli ? unsafeSettings(cli.args, { toolList: false }) : [], notes,
      ...(it.orphan && duo.available ? { inactive: true } : {}),
    });
  });
}

export function analyzeGitlab(snap) {
  const agents = [];
  const consumers = [];
  const gaps = [];
  for (const repo of snap.repos) {
    try {
      const { cfg, jobs, found } = findAgentJobs(snap, repo);
      agents.push(...found.map((j) => analyzeCiJob(snap, repo, j, cfg)));
      const vars = projectVars(snap, repo);
      for (const j of jobs) {
        if (found.some((f) => f.name === j.name)) continue;
        for (const k of varRefs(j.script + JSON.stringify(j.job.variables || {}))) {
          const v = vars.find((x) => x.key === k && inScope(x, j.env));
          if (v) consumers.push({ sharedKey: `${v.owner}:${k}`, consumer: `${repo.name}#${j.name}` });
        }
      }
    } catch (e) { gaps.push({ scope: repo.name, what: repo.ciPath || '.gitlab-ci.yml', reason: `Could not parse: ${e.message}` }); }
    agents.push(...duoAgents(snap, repo));
  }
  return { agents, consumers, gaps };
}
