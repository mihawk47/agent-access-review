import { findClis, findImage, unsafeSettings } from '../catalog.js';
import { classify, grant, makeAgent, plural, summarizeUsage, withRuns } from '../model.js';
import { resolveOwner } from '../owners.js';
import { arr, isForgeToken, isModelKey, isObj, lineOf, looksSecret, parseYaml, str, uniq } from '../util.js';

const varRefs = (t) => uniq([...str(t).matchAll(/\$\(([A-Za-z_][\w.]*)\)|\$\{?([A-Za-z_]\w*)/g)].map((m) => m[1] || m[2]));

function stepText(step) {
  if (!isObj(step)) return str(step);
  return [step.script, step.bash, step.pwsh, step.powershell, step.task, JSON.stringify(step.inputs || {}), JSON.stringify(step.env || {})].map(str).join('\n');
}

function walk(node, files, out, depth = 0) {
  if (depth > 6 || node == null) return;
  if (Array.isArray(node)) { node.forEach((n) => walk(n, files, out, depth)); return; }
  if (!isObj(node)) return;
  if (node.template && files?.[node.template]) {
    try { walk(parseYaml(files[node.template]), files, out, depth + 1); } catch { /* unresolved template */ }
  }
  if (node.steps) walk(node.steps, files, out, depth);
  if (node.jobs) walk(node.jobs, files, out, depth);
  if (node.stages) walk(node.stages, files, out, depth);
  if (node.strategy?.runOnce) walk(node.strategy.runOnce, files, out, depth);
  if (node.script || node.bash || node.pwsh || node.powershell || node.task) out.push(node);
}

export function pipelineSteps(doc, files) {
  const out = [];
  walk(doc, files, out);
  return out;
}

function groupsOf(doc) {
  const names = [];
  const take = (vars) => {
    for (const v of arr(vars)) if (isObj(v) && v.group) names.push(str(v.group));
  };
  take(doc?.variables);
  for (const job of arr(doc?.jobs)) take(job?.variables);
  for (const stage of arr(doc?.stages)) {
    take(stage?.variables);
    for (const job of arr(stage?.jobs)) take(job?.variables);
  }
  return uniq(names);
}

const CONNECTION_KEYS = ['connectedServiceName', 'azureSubscription', 'serviceConnection', 'kubernetesServiceConnection', 'dockerRegistryServiceConnection'];

function connectionsOf(steps, raw) {
  const names = [];
  const take = (obj) => {
    if (!isObj(obj)) return;
    for (const k of CONNECTION_KEYS) if (obj[k]) names.push(str(obj[k]));
    if (obj.inputs) take(obj.inputs);
  };
  for (const step of steps) take(step);
  for (const m of str(raw).matchAll(/(?:connectedServiceName|azureSubscription|serviceConnection|kubernetesServiceConnection|dockerRegistryServiceConnection)\s*:\s*['"]?([^\s'"]+)/gi)) names.push(m[1]);
  return uniq(names.filter(Boolean));
}

function detect(step) {
  const text = stepText(step);
  const clis = findClis(text);
  if (clis.length) return { vendor: uniq(clis.map((c) => c.vendor)).join(', '), text, unsafe: uniq(clis.flatMap((c) => unsafeSettings(c.args, { toolList: false }))) };
  const img = findImage(step.container || step.image);
  if (img) return { vendor: img, text, unsafe: [] };
  return null;
}

function triggersOf(repo, doc, text) {
  const pr = doc?.pr !== undefined || repo.prPolicy;
  const open = repo.visibility === 'public' || repo.visibility == null;
  const readsPr = /System\.PullRequest|PullRequest\.(Title|Description)|review/i.test(text);
  const out = [{ event: 'ci', who: 'People who can push', exposure: 'members', privileged: true, detail: doc?.trigger === 'none' ? 'The YAML trigger is none; a branch policy or manual run can still start it.' : '' }];
  if (pr) {
    out.push({
      event: 'pull-request', who: open ? 'Anyone who can open a pull request' : 'People who can open a pull request',
      exposure: open && readsPr ? 'outsider-input' : 'members', privileged: true,
      detail: readsPr ? 'The pipeline reads pull request text.' : 'Pull request validation is enabled.',
    });
  }
  return out;
}

function policyNotes(repo) {
  const p = repo.policies;
  if (!p) return ['Branch policies could not be read, so approval rules for agent pull requests are unknown.'];
  const notes = [];
  if (p.creatorVoteCounts) notes.push('The pull request creator\'s approval counts. An agent acting as that user can satisfy the review.');
  if (p.mostRecentPusherCanApprove !== false && p.blockLastPusher !== true) notes.push('The most recent pusher is not clearly blocked from approving.');
  if (!p.resetOnPush) notes.push('Approvals are not reset when new commits are pushed.');
  if (p.bypass) notes.push('At least one identity can bypass branch policies.');
  return notes;
}

function analyzePipeline(snap, repo, path, doc) {
  const steps = pipelineSteps(doc, repo.files);
  const hits = steps.map((s) => ({ step: s, found: detect(s) })).filter((x) => x.found);
  if (!hits.length) return null;
  const text = hits.map((h) => h.found.text).join('\n') + '\n' + JSON.stringify(doc.variables || {});
  const vendor = uniq(hits.map((h) => h.found.vendor)).join(', ');
  const history = repo.history?.[path] || repo.history;
  const status = history?.status || 'unavailable';
  const runs = status === 'unavailable' ? [] : arr(history.runs);
  const grants = [];
  const notes = [`Detected from ${hits.length === 1 ? 'one step' : `${hits.length} steps`}.`, ...policyNotes(repo)];
  const groups = groupsOf(doc);
  const linked = arr(repo.variableGroups).filter((g) => groups.includes(g.name));
  if (groups.some((n) => !linked.some((g) => g.name === n))) notes.push('Some linked variable groups could not be read.');

  const refs = new Set(varRefs(text));
  const seen = new Set();
  for (const group of linked) {
    for (const v of arr(group.variables)) {
      if (seen.has(v.name)) continue;
      seen.add(v.name);
      const referenced = refs.has(v.name) || isModelKey(v.name);
      if (!referenced && !(v.secret || looksSecret(v.name))) continue;
      const c = referenced
        ? classify(status, runs, [], { usedText: `Available from variable group ${group.name} in ${plural(runs.length, 'run')}.`, unusedText: 'The pipeline did not run in the window.' })
        : classify(status, [], runs, { possibleText: `Not referenced, but variable group ${group.name} injects it into ${plural(runs.length, 'run')}.`, unusedText: 'The pipeline did not run in the window.' });
      const g = grant({ kind: 'secret', name: v.name, scope: group.shared ? 'project' : 'variable-group', sharedKey: `${repo.project}:${group.name}:${v.name}`, referenced, write: isForgeToken(v.name), forgeToken: isForgeToken(v.name), ...c });
      if (!referenced && c.usage === 'possibly-used' && status === 'complete') g.inferable = true;
      grants.push(withRuns(g, referenced ? runs : [], referenced ? [] : runs));
    }
  }

  for (const name of connectionsOf(steps, repo.files?.[path])) {
    const ep = arr(repo.serviceConnections).find((s) => s.name === name);
    grants.push(withRuns(grant({
      kind: 'secret', name, scope: 'service-connection', sharedKey: `${repo.project}:connection:${name}`, referenced: true, write: true,
      level: ep?.type || 'unknown',
      ...classify(status, runs, [], { usedText: `Service connection available in ${plural(runs.length, 'run')}.`, unusedText: 'The pipeline did not run in the window.' }),
    }), runs));
  }

  const raw = repo.files?.[path];
  return makeAgent({
    platform: 'azure', kind: 'pipeline', key: path, name: str(doc.name) || path, vendor,
    repo: repo.name, path, line: lineOf(raw, hits[0].found.vendor.split(',')[0]) || 1,
    url: repo.url || null,
    owner: resolveOwner(repo, path, 'azure'),
    identity: 'Azure Pipelines build service, plus any service connection the pipeline uses',
    coverage: { scope: repo.jobAuthScope === 'project' ? 'project' : repo.jobAuthScope === 'collection' ? 'organization' : 'unknown', repos: [repo.name], note: repo.jobAuthScope ? null : 'Job authorization scope could not be read.' },
    triggers: triggersOf(repo, doc, text),
    grants, usage: summarizeUsage(history, runs),
    weakenedSafeguards: uniq(hits.flatMap((h) => h.found.unsafe)),
    notes,
    target: { job: path },
  });
}

export function analyzeAzure(snap) {
  const agents = [];
  const consumers = [];
  const gaps = [];
  for (const repo of snap.repos) {
    const paths = Object.keys(repo.files || {}).filter((p) => /(^|\/)azure-pipelines.*\.ya?ml$/.test(p) || p.startsWith('.azure-pipelines/') || p.startsWith('.azuredevops/'));
    for (const path of paths) {
      let doc;
      try { doc = parseYaml(repo.files[path]); } catch (e) { gaps.push({ scope: repo.name, what: path, reason: `Could not parse: ${e.message}` }); continue; }
      if (!isObj(doc)) continue;
      const agent = analyzePipeline(snap, repo, path, doc);
      if (agent) agents.push(agent);
      for (const group of groupsOf(doc)) consumers.push({ sharedKey: `${repo.project}:${group}`, consumer: `${repo.name}/${path}` });
    }
  }
  return { agents, consumers, gaps };
}

export const isAzureCi = (p) => /(^|\/)azure-pipelines.*\.ya?ml$/.test(p) || /^\.azure-pipelines\/.+\.ya?ml$/.test(p) || /^\.azuredevops\/.+\.ya?ml$/.test(p);
