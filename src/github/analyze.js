import { claudeAllowedTools, findAction, findClis, findImage, flagSet, GITHUB_APPS, unsafeInputs, unsafeSettings } from '../catalog.js';
import { classify, grant, makeAgent, plural, summarizeUsage, withRuns } from '../model.js';
import { resolveOwner } from '../owners.js';
import { arr, isObj, lineOf, parseYaml, str, truthy, uniq } from '../util.js';
import { defaultPerms, mayUse, normalizePerms, SCOPES, stepScopes, TOKEN_RE, toolScopes } from './steps.js';

export const isWorkflow = (p) => /^\.github\/workflows\/[^/]+\.ya?ml$/.test(p);
const COPILOT_SETUP = '.github/workflows/copilot-setup-steps.yml';

// ---------- parsing ----------

export function secretRefs(v) {
  const t = str(v);
  const out = [];
  for (const m of t.matchAll(/secrets(?:\.([A-Za-z_]\w*)|\[\s*['"]([A-Za-z_]\w*)['"]\s*\])/gi)) {
    const n = (m[1] || m[2]).toUpperCase();
    if (n !== 'GITHUB_TOKEN') out.push(n);
  }
  if (/toJSON\(\s*secrets\s*\)|secrets\[\s*(?!['"])/i.test(t)) out.push('*');
  return uniq(out);
}

const UNTRUSTED = /github\.event\.(?:issue|pull_request|comment|review|discussion|head_commit|commits|pages|workflow_run|client_payload)\b[\w.[\]*]*(?:title|body|message|ref|label|name|email|text|diff_hunk|path|client_payload)|github\.event\.client_payload|github\.head_ref|toJSON\(\s*github(?:\.event)?/i;
const hasUntrusted = (t) => [...str(t).matchAll(/\$\{\{([\s\S]*?)\}\}/g)].some((m) => UNTRUSTED.test(m[1]));

function triggersOf(on) {
  if (typeof on === 'string') return { [on]: {} };
  if (Array.isArray(on)) return Object.fromEntries(on.map((e) => [e, {}]));
  return isObj(on) ? Object.fromEntries(Object.entries(on).map(([k, v]) => [k, v || {}])) : {};
}

function stepAgent(step) {
  const a = findAction(step.uses);
  if (a) return { ...a, inputs: isObj(step.with) ? step.with : {} };
  if (str(step.uses).startsWith('docker://')) {
    const v = findImage(str(step.uses).slice(9));
    if (v) return { vendor: v, inputs: step.with || {}, cli: true };
  }
  if (step.run) {
    const c = findClis(step.run)[0];
    if (c) return { vendor: c.vendor, inputs: {}, cli: true, args: c.args, script: str(step.run) };
  }
  return null;
}

function expandSteps(steps, files, depth = 0) {
  return arr(steps).filter(isObj).map((s) => {
    const uses = str(s.uses);
    if (uses.startsWith('./') && depth < 3) {
      const dir = uses.slice(2).replace(/\/$/, '');
      const text = files[`${dir}/action.yml`] || files[`${dir}/action.yaml`];
      if (text) {
        try {
          const inner = expandSteps(parseYaml(text)?.runs?.steps, files, depth + 1);
          return { ...s, _inner: inner };
        } catch { /* fall through as opaque */ }
      }
    }
    return s;
  });
}
const flat = (steps) => steps.flatMap((s) => (s._inner ? flat(s._inner) : [s]));

function defaultStepName(s) {
  if (s.name) return str(s.name);
  if (s.uses) return `Run ${s.uses}`;
  return `Run ${str(s.run).trim().split('\n')[0]}`;
}

/** Split `owner/repo/path@ref` or `./path@ref` into its parts. */
export function parseCallee(uses) {
  const m = /^(\.\/|[\w.-]+\/[\w.-]+\/)([^@\s]+\.ya?ml)(?:@(\S+))?$/.exec(str(uses));
  return m ? { local: m[1] === './', repo: m[1] === './' ? null : m[1].slice(0, -1), path: m[2], ref: m[3] || null } : null;
}

/** Key under which a called workflow is stored in repo.files. */
export const calleeKey = (callerRepo, c) => (c.local ? c.path : `${c.repo}/${c.path}@${c.ref || 'HEAD'}`);

/** Permissions a called workflow's jobs receive: the caller's grant, capped by the callee's own declaration. */
function calledPerms(caller, callee) {
  const a = normalizePerms(caller);
  const b = normalizePerms(callee);
  if (!a) return b;
  if (!b) return a;
  const rank = { read: 1, write: 2 };
  return Object.fromEntries(Object.entries(b).map(([k, v]) => [k, (rank[a[k]] || 0) >= (rank[v] || 0) ? v : a[k]]).filter(([, v]) => v));
}

/**
 * Jobs of a called workflow, presented as jobs of the caller. The caller's triggers decide who can start them,
 * and the caller's history records them as "<caller job> / <called job>".
 */
function calledJobs(callerId, callerJob, callerPerms, repo, files, depth, callerName = callerId) {
  const c = parseCallee(callerJob.uses);
  const text = c && files[calleeKey(repo.name, c)];
  if (!text || depth > 3) return [];
  let doc;
  try { doc = parseYaml(text); } catch { return []; }
  if (!isObj(doc?.jobs)) return [];
  const passed = callerJob.secrets === 'inherit' ? 'inherit' : isObj(callerJob.secrets) ? uniq([...Object.keys(callerJob.secrets).map((k) => k.toUpperCase()), ...secretRefs(callerJob.secrets)]) : [];
  const out = [];
  for (const [id, j] of Object.entries(doc.jobs)) {
    if (!isObj(j)) continue;
    const shown = `${callerName} / ${str(j.name || id)}`;
    if (j.uses) { out.push(...calledJobs(`${callerId}/${id}`, j, calledPerms(callerJob.permissions ?? callerPerms, doc.permissions), repo, files, depth + 1, shown)); continue; }
    const steps = expandSteps(j.steps, files).map((s) => ({ ...s, _agent: flat([s]).map(stepAgent).find(Boolean) || null }));
    const job = { ...j, name: shown, permissions: calledPerms(callerJob.permissions ?? callerPerms, j.permissions ?? doc.permissions) ?? undefined };
    out.push({
      id: `${callerId}/${id}`, job, steps, agents: steps.filter((s) => s._agent),
      calledFrom: { path: c.local ? c.path : `${c.repo}/${c.path}`, local: c.local, text, env: doc.env, secretsInherit: passed === 'inherit', passedSecrets: passed === 'inherit' ? [] : passed },
    });
  }
  return out;
}

/** Parse a workflow into the agent jobs it contains. Returns null when there are none. */
export function inspectWorkflow(path, text, files = {}, repo = { name: '' }, gaps = null) {
  if (path === COPILOT_SETUP) return null;
  const doc = parseYaml(text);
  if (!isObj(doc) || !isObj(doc.jobs)) return null;
  const jobs = Object.entries(doc.jobs).filter(([, j]) => isObj(j)).flatMap(([id, j]) => {
    if (j.uses) {
      const c = parseCallee(j.uses);
      if (gaps && (!c || files[calleeKey(repo.name, c)] == null)) gaps.push({ scope: repo.name, what: path, reason: `Called workflow ${j.uses} could not be read; agents inside it are not reviewed.` });
      return calledJobs(id, j, doc.permissions, repo, files, 1, str(j.name || id));
    }
    const steps = expandSteps(j.steps, files).map((s) => ({ ...s, _agent: flat([s]).map(stepAgent).find(Boolean) || null }));
    return [{ id, job: j, steps, agents: steps.filter((s) => s._agent) }];
  });
  const wf = { path, text, doc, on: triggersOf(doc.on), jobs };
  if (path.endsWith('.lock.yml') && (/^# gh-aw-metadata:/m.test(text) || (doc.jobs.agent && doc.jobs.activation))) {
    let meta = {};
    try { meta = JSON.parse(/^# gh-aw-metadata:\s*(\{.*\})/m.exec(text)?.[1] || '{}'); } catch { /* keep empty */ }
    let front = {};
    const md = files[path.replace(/\.lock\.yml$/, '.md')];
    const fm = md && /^---\r?\n([\s\S]*?)\r?\n---/.exec(md);
    if (fm) { try { front = parseYaml(fm[1]) || {}; } catch { /* keep empty */ } }
    wf.aw = { engine: meta.agent_id || str(front.engine?.id || front.engine) || 'copilot', front, source: md ? path.replace(/\.lock\.yml$/, '.md') : path };
    return wf;
  }
  return jobs.some((j) => j.agents.length) ? wf : null;
}

export function localRefs(text) {
  return uniq([...str(text).matchAll(/uses:\s*["']?\.\/([^\s"'#]+)/g)].map((m) => m[1].replace(/\/$/, '')));
}

// ---------- triggers ----------

const OPEN_EVENTS = new Set(['issues', 'issue_comment', 'pull_request_target', 'discussion', 'discussion_comment', 'workflow_run', 'gollum']);
const PR_EVENTS = new Set(['pull_request', 'pull_request_review', 'pull_request_review_comment']);
const MEMBER_EVENTS = new Set(['push', 'workflow_dispatch', 'schedule', 'release', 'create', 'delete', 'merge_group', 'repository_dispatch', 'deployment', 'deployment_status', 'check_run', 'check_suite', 'status', 'page_build', 'milestone', 'label', 'registry_package', 'branch_protection_rule']);
const WRITER_ONLY_TYPES = new Set(['labeled', 'unlabeled', 'assigned', 'unassigned', 'review_requested', 'review_request_removed', 'milestoned', 'demilestoned']);
const GUARD = /author_association|github\.(?:triggering_)?actor\s*==|head\.repo\.(?:full_name|fork)|repository\.fork|contains\(\s*fromJSON|permission/i;

function describeTriggers(on, { isPublic, fork, agent, cond, readsInput, injects }) {
  return Object.entries(on).map(([event, cfg]) => {
    const types = arr(cfg?.types).map(str);
    const t = { event, who: 'People with write access', exposure: 'members', privileged: true, detail: '' };
    const notes = [];
    if (event === 'workflow_call') return { ...t, who: 'Callers of this reusable workflow', exposure: 'unknown', detail: 'Exposure depends on the calling workflows.' };
    if (event === 'schedule') t.who = 'Runs on a schedule';
    const isOpen = OPEN_EVENTS.has(event);
    const isPr = PR_EVENTS.has(event);
    if (!isOpen && !isPr) {
      if (!MEMBER_EVENTS.has(event)) { t.who = 'Depends on the event source'; t.exposure = 'unknown'; }
      return t;
    }
    if (isPublic === false) { t.who = 'People with access to this private repository'; return t; }
    if (isPublic == null) notes.push('Repository visibility is unknown; treated as public.');

    if (isPr) {
      const privileged = fork?.writeTokens === true || fork?.secrets === true;
      if (!privileged) {
        return { ...t, who: 'Anyone who can open a pull request', exposure: 'outsider-starts', privileged: false, detail: ['Runs from forks get a read-only token and no secrets.', ...notes].join(' ') };
      }
      notes.push('This repository sends write tokens or secrets to fork pull requests.');
    }
    if (agent?.forkInput && !truthy(agent.inputs[agent.forkInput]) && (event === 'pull_request_target' || event === 'workflow_run')) {
      return { ...t, who: 'People with write access', detail: 'The action skips runs that come from forks.' };
    }
    const writerOnly = types.length > 0 && types.every((x) => WRITER_ONLY_TYPES.has(x));
    let open = !writerOnly;
    let who = writerOnly ? 'People who can label or assign' : event === 'workflow_run' ? 'Anyone who can start the upstream workflow' : 'Anyone who can open an issue, comment, or pull request';
    if (agent?.gated) {
      const opened = (agent.gates || []).filter((g) => str(agent.inputs[g.input]).trim() === g.wildcard && (!g.requires || agent.inputs[g.requires]));
      const partial = (agent.gates || []).filter((g) => !g.bots && str(agent.inputs[g.input]).trim() && str(agent.inputs[g.input]).trim() !== g.wildcard);
      if (opened.some((g) => !g.bots)) { if (open) notes.push(`${opened[0].input}: '*' turns off the action's write-access check.`); }
      else if (opened.length && open) { who = 'People with write access and any bot or GitHub App'; notes.push(`${opened[0].input}: '*' admits any bot.`); }
      else {
        open = false;
        who = 'People with write access (checked by the action)';
        if (partial.length) notes.push(`Also allowed: ${str(agent.inputs[partial[0].input])}.`);
      }
    }
    if (open && GUARD.test(cond || '')) notes.push('An if: condition may restrict who can start it; review it manually.');
    if (injects) notes.push('Event text is inserted directly into the prompt or arguments.');
    t.who = who;
    t.exposure = open ? 'outsider-starts' : readsInput ? 'outsider-input' : 'members';
    if (!open && readsInput) notes.push('The agent still reads issue or pull request text that outsiders can write.');
    t.detail = notes.join(' ');
    return t;
  });
}

// ---------- history ----------

function matchJob(run, j) {
  const name = str(j.job.name || j.id);
  const prefix = name.split('${{')[0];
  return arr(run.jobs).filter((r) => r.name === name || r.name.startsWith(`${name} (`) || (prefix !== name && r.name.startsWith(prefix)));
}
const ran = (c) => c && c !== 'skipped';

/** Whether step i of job j executed in a recorded job. Unknown mapping counts as executed. */
function stepRan(rec, j, i) {
  const steps = arr(rec.steps).filter((s) => !/^(Set up job|Complete job|Post |Stop containers|Initialize containers)/.test(s.name));
  const want = defaultStepName(j.steps[i]);
  const exact = steps.filter((s) => s.name === want);
  if (exact.length === 1) return ran(exact[0].conclusion);
  if (steps.length === j.steps.length) return ran(steps[i].conclusion);
  return true;
}

function jobRuns(history, j) {
  const out = [];
  for (const run of arr(history?.runs)) {
    if (!run.jobs) { out.push({ run, ran: j.steps.map(() => true), detailed: false }); continue; }
    const recs = matchJob(run, j);
    if (!recs.length) {
      // A job missing from the record may have been renamed; be conservative.
      out.push({ run, ran: j.steps.map(() => true), detailed: false, unmatched: true });
      continue;
    }
    const live = recs.filter((r) => ran(r.conclusion));
    if (!live.length) continue;
    out.push({ run, ran: j.steps.map((_, i) => live.some((r) => stepRan(r, j, i))), detailed: true });
  }
  return out;
}

/** Map observed side effects of an identity to runs. */
function observed(activity, login, scope, runs) {
  if (!activity || !login) return null;
  const events = arr(activity.events).filter((e) => e.actor?.toLowerCase() === login.toLowerCase() && arr(e.scopes).includes(scope));
  const hit = [];
  for (const r of runs) {
    const start = Date.parse(r.run.at);
    const end = Date.parse(r.run.endedAt || r.run.at) + 120000;
    if (events.some((e) => { const t = Date.parse(e.at); return t >= start - 5000 && t <= end; })) hit.push(r.run);
  }
  return { count: events.length, hit };
}

// ---------- secrets ----------

function secretGrant(name, repo, env, extra) {
  const envSecrets = env && repo.environments?.[env]?.secrets;
  let scope = 'unknown';
  if (envSecrets?.includes(name)) scope = 'environment';
  else if (repo.secrets?.includes(name)) scope = 'repository';
  else if (repo.orgSecrets?.includes(name)) scope = 'organization';
  else if (repo.secrets && repo.orgSecrets) scope = 'missing';
  const sharedKey = scope === 'organization' ? `org:${name}` : scope === 'environment' ? `${repo.name}:${env}:${name}` : `${repo.name}:${name}`;
  return grant({ kind: 'secret', name, scope, sharedKey, ...extra });
}

// ---------- workflow agents ----------

function jobPerms(wf, job, repo) {
  const own = normalizePerms(job.permissions);
  if (own) return { perms: own, source: 'job' };
  const top = normalizePerms(wf.doc.permissions);
  if (top) return { perms: top, source: 'workflow' };
  const d = defaultPerms(repo.defaultPermissions);
  if (d) return { perms: d, source: `default (${repo.defaultPermissions === 'write' ? 'permissive' : 'restricted'})` };
  return { perms: null, source: 'default (unknown)' };
}

function usesApp(agent, env) {
  if (!agent.app) return false;
  if (agent.appEnvOptOut) return !truthy(env[agent.appEnvOptOut]);
  return !agent.inputs[agent.tokenInput];
}

function extraPerms(v) {
  const out = {};
  for (const m of str(v).matchAll(/([a-z_-]+)\s*:\s*(read|write)/g)) out[m[1].replace(/_/g, '-')] = m[2];
  return out;
}

function analyzeJob(repo, wf, j) {
  const { perms, source } = jobPerms(wf, j.job, repo);
  const env = { ...((j.calledFrom ? j.calledFrom.env : wf.doc.env) || {}), ...(j.job.env || {}) };
  const ambient = JSON.stringify([j.calledFrom ? j.calledFrom.env : wf.doc.env, j.job.env, j.job.container, j.job.services]);
  const ambientToken = TOKEN_RE.test(ambient) || j.steps.some((s) => /GITHUB_ENV/.test(str(s.run)) && TOKEN_RE.test(JSON.stringify(s)));
  const persisted = j.steps.some((s) => /^actions\/checkout@/i.test(str(s.uses)) && str(s.with?.['persist-credentials']) !== 'false');
  const agent = j.agents[0]._agent;
  const stepEnv = { ...env, ...(j.agents[0].env || {}) };
  const app = usesApp(agent, stepEnv);
  const customToken = agent.tokenInput && agent.inputs[agent.tokenInput] && !TOKEN_RE.test(str(agent.inputs[agent.tokenInput]));
  const history = repo.history?.[wf.path];
  let status = history?.status || 'unavailable';
  const runs = status === 'unavailable' ? [] : jobRuns(history, j);
  const agentIdx = j.steps.map((s, i) => (s._agent ? i : -1)).filter((i) => i >= 0);
  const agentRuns = runs.filter((r) => agentIdx.some((i) => r.ran[i]));
  const notes = [];
  let histNote = history?.note;
  if (runs.some((r) => r.unmatched) && status === 'complete') { status = 'partial'; histNote = 'Some recorded jobs could not be matched to this job.'; }

  const scopes = j.steps.map((s) => {
    if (s._inner) {
      const all = flat([s]).map((x) => (stepAgent(x) ? { definite: new Set(), possible: new Set(['*']) } : stepScopes(x, { ambientToken: true, persisted })));
      return { definite: new Set(all.flatMap((a) => [...a.definite])), possible: new Set(all.flatMap((a) => [...a.possible])) };
    }
    const a = s._agent;
    if (!a) return stepScopes(s, { ambientToken, persisted });
    const e = { ...env, ...(s.env || {}) };
    const definite = new Set(Object.keys(a.needs || {}));
    let possible = new Set();
    const viaApp = usesApp(a, e);
    if ((viaApp && a.appNeedsOidc) || flagSet(a.inputs, a.oidcInputs)) definite.add('id-token');
    const ownToken = TOKEN_RE.test(JSON.stringify([s.with, s.env, s.run]));
    const reaches = ambientToken || ownToken || persisted || (!a.cli && !viaApp && !a.noDefaultToken);
    if (reaches) {
      const args = [a.inputs.claude_args, a.inputs.settings, a.args].map(str).join(' ');
      // In auto mode (the action's default) an allowlist is not a boundary.
      const mode = /--permission-mode[\s=]+["']?(\w+)/.exec(args)?.[1];
      const strict = mode ? /^(default|manual|dontAsk|acceptEdits|plan)$/.test(mode) : Boolean(a.cli || a.inputs.allowed_non_write_users || a.inputs.allowed_bots);
      const tools = a.vendor === 'Claude Code' && strict && !unsafeInputs(a.inputs).length && !unsafeSettings(a.args, { toolList: false }).length
        ? toolScopes(claudeAllowedTools(args, a.inputs.allowed_tools)) : null;
      if (tools && !a.cli) {
        // The action itself comments and pushes on the agent's behalf.
        tools.add('issues'); tools.add('pull-requests');
        if (mode === 'acceptEdits' || !a.inputs.prompt) tools.add('contents');
      }
      const readonly = ['sandbox', 'permission-profile'].some((k) => /read-only/.test(str(a.inputs[k])));
      if (readonly) possible = new Set();
      else if (tools) possible = tools;
      else if (!a.cli && !ambientToken && !ownToken && (viaApp || a.noDefaultToken)) possible = new Set(['contents']);
      else possible = new Set(['*']);
      if (a.cli) {
        const rest = stepScopes({ ...s, run: a.script.split('\n').filter((l) => !findClis(l).length).join('\n') }, { ambientToken, persisted });
        rest.definite.forEach((x) => definite.add(x));
        rest.possible.forEach((x) => possible.add(x));
      }
    }
    // Vendor templates declare these alongside the app token, so do not call them unused.
    if (viaApp) for (const k of Object.keys({ ...a.appPerms, ...extraPerms(a.inputs[a.extraPermsInput]) })) possible.add(k);
    return { definite, possible };
  });

  const grants = [];
  const login = 'github-actions[bot]';
  if (!perms) {
    grants.push(grant({ kind: 'permission', name: 'GITHUB_TOKEN', level: 'unknown', write: true, via: 'GITHUB_TOKEN', evidence: 'No permissions block, and the default token permissions could not be read.' }));
  } else {
    for (const [scope, level] of Object.entries(perms)) {
      if (level !== 'write') { grants.push(grant({ kind: 'permission', name: scope, level, via: 'GITHUB_TOKEN', usage: 'n/a', evidence: 'Read access is not assessed.' })); continue; }
      const known = SCOPES.includes(scope);
      const used = runs.filter((r) => r.ran.some((x, i) => x && scopes[i].definite.has(scope))).map((r) => r.run);
      const possible = runs.filter((r) => !used.includes(r.run) && r.ran.some((x, i) => x && (!known || mayUse(scopes[i], scope)))).map((r) => r.run);
      const obs = observed(repo.activity, login, scope, runs);
      let c = classify(status, used, possible, {
        unusedText: runs.length ? `None of the steps that ran in ${plural(runs.length, 'run')} use this permission.` : 'The job did not run in the window.',
        possibleText: `Code in ${plural(possible.length, 'run')} had access to this token; GitHub does not log individual permission use.`,
      });
      if (obs?.hit.length && !used.length) {
        c = { usage: 'possibly-used', evidence: `${login} made a matching change during ${plural(obs.hit.length, 'run')}. Other workflows share this identity.` };
      }
      grants.push(withRuns(grant({ kind: 'permission', name: scope, level, write: true, via: 'GITHUB_TOKEN', ...c }), used, possible));
    }
  }

  if (app) {
    const appPerms = { ...agent.appPerms, ...extraPerms(agent.inputs[agent.extraPermsInput]) };
    for (const [scope, level] of Object.entries(appPerms)) {
      const via = `${agent.app} app`;
      if (level !== 'write') { grants.push(grant({ kind: 'permission', name: scope, level, via, usage: 'n/a', evidence: 'Read access is not assessed.' })); continue; }
      const obs = observed(repo.activity, `${agent.app}[bot]`, scope, agentRuns);
      const used = obs?.hit || [];
      const possible = agentRuns.map((r) => r.run).filter((r) => !used.includes(r));
      const c = classify(status, used, possible, {
        usedText: `${agent.app}[bot] made a matching change during ${plural(used.length, 'run')}.`,
        possibleText: `The ${agent.app} app token carried this in ${plural(possible.length, 'run')}${obs && ['contents', 'issues', 'pull-requests'].includes(scope) ? '; no matching pull request, issue, or comment was seen' : ''}.`,
        unusedText: 'The agent did not run in the window.',
      });
      grants.push(withRuns(grant({ kind: 'permission', name: scope, level, write: true, via, fixed: true, ...c }), used, possible));
    }
    notes.push(`The agent acts through the ${agent.app} GitHub App, whose token is independent of the job's permissions block.`);
  }

  const envName = isObj(j.job.environment) ? str(j.job.environment.name) : str(j.job.environment);
  const secretUse = new Map();
  const add = (n, idx) => { if (!secretUse.has(n)) secretUse.set(n, new Set()); secretUse.get(n).add(idx); };
  secretRefs(ambient).forEach((n) => add(n, -1));
  if (j.calledFrom?.secretsInherit) [...arr(repo.secrets), ...arr(repo.orgSecrets)].forEach((n) => add(n, -1));
  else arr(j.calledFrom?.passedSecrets).forEach((n) => add(n, -1));
  j.steps.forEach((s, i) => secretRefs(s).forEach((n) => add(n, i)));
  for (const [name, idx] of secretUse) {
    const used = runs.filter((r) => idx.has(-1) || [...idx].some((i) => r.ran[i])).map((r) => r.run);
    const c = classify(status, used, [], { usedText: `Passed to ${plural(used.length, 'run')}.`, unusedText: 'No step that references it ran in the window.' });
    grants.push(withRuns(secretGrant(name, repo, envName, c), used));
  }

  const cfgText = j.agents.map((s) => [...(s._agent.prompts || []), ...(s._agent.config || [])].map((k) => str(s._agent.inputs[k])).join('\n') + '\n' + str(s._agent.script)).join('\n');
  const tainted = Object.entries(stepEnv).filter(([, v]) => hasUntrusted(v)).map(([k]) => k);
  const injects = hasUntrusted(cfgText) || tainted.some((k) => new RegExp(`\\$\\{?${k}\\b|env\\.${k}\\b`).test(cfgText));
  const cond = [j.job.if, ...j.agents.map((s) => s.if)].map(str).join(' ');
  const envInfo = envName ? repo.environments?.[envName] : null;

  return makeAgent({
    platform: 'github', kind: 'workflow', key: `${wf.path}#${j.id}`,
    name: `${str(wf.doc.name) || wf.path.split('/').pop()} / ${str(j.job.name) || j.id}`,
    vendor: uniq(j.agents.map((s) => s._agent.vendor)).join(', '),
    repo: repo.name, path: j.calledFrom?.path || wf.path, line: lineOf(j.calledFrom?.text || wf.text, `${j.id.split('/').pop()}:`),
    url: repo.url && (!j.calledFrom || j.calledFrom.local) ? `${repo.url}/blob/${repo.defaultBranch}/${j.calledFrom?.path || wf.path}` : null,
    owner: resolveOwner(repo, j.calledFrom?.local ? j.calledFrom.path : wf.path, 'github'),
    identity: app ? `${agent.app}[bot] (GitHub App)` : customToken ? `Custom token ${secretRefs(agent.inputs[agent.tokenInput]).join(', ') || '(from a step output)'}` : 'GITHUB_TOKEN (github-actions[bot])',
    coverage: customToken ? { scope: 'unknown', repos: [repo.name], note: 'Reach depends on the custom token.' } : { scope: 'single', repos: [repo.name], note: null },
    triggers: describeTriggers(wf.on, { isPublic: repo.public, fork: repo.forkPolicy, agent, cond, readsInput: true, injects }),
    grants,
    environment: envName ? { name: envName, protected: envInfo ? Boolean(envInfo.protected) : null } : null,
    usage: summarizeUsage(history && { status, note: histNote }, agentRuns.map((r) => r.run)),
    weakenedSafeguards: uniq(j.agents.flatMap((s) => (s._agent.cli ? unsafeSettings(s._agent.args, { toolList: false }) : unsafeInputs(s._agent.inputs)))),
    notes: [`GITHUB_TOKEN permissions come from: ${source}.`, ...(j.calledFrom ? [`Called by ${wf.path} as job ${j.id.split('/')[0]}; triggers and history come from the caller.`] : []), ...notes],
    target: { job: j.id, permissions: perms, jobRuns: runs.length },
  });
}

function analyzeAw(repo, wf) {
  const history = repo.history?.[wf.path];
  const status = history?.status || 'unavailable';
  const per = wf.jobs.map((j) => ({ j, runs: status === 'unavailable' ? [] : jobRuns(history, j).map((r) => r.run) }));
  const main = per.find((p) => p.j.id === 'agent') || per[0];
  const grants = new Map();
  for (const { j, runs } of per) {
    const direct = j === main.j;
    const via = direct ? 'GITHUB_TOKEN' : 'safe outputs';
    for (const [scope, level] of Object.entries(jobPerms(wf, j.job, repo).perms || {})) {
      if (!direct && level !== 'write') continue;
      const id = `${via}:${scope}`;
      const prev = grants.get(id);
      const all = uniq([...(prev?._runs?.used || []), ...runs]);
      const c = level === 'write' ? classify(status, all, [], { usedText: `Granted to a job that ran ${plural(all.length, 'time')}.` }) : { usage: 'n/a', evidence: 'Read access is not assessed.' };
      grants.set(id, withRuns(grant({ kind: 'permission', name: scope, level, write: level === 'write', via, fixed: true, ...c }), all));
    }
    for (const name of secretRefs([wf.doc.env, j.job])) {
      if (repo.secrets && repo.orgSecrets && !repo.secrets.includes(name) && !repo.orgSecrets.includes(name)) continue; // optional gh-aw secrets
      const id = `secret:${name}`;
      const all = uniq([...(grants.get(id)?._runs?.used || []), ...runs]);
      grants.set(id, withRuns(secretGrant(name, repo, null, { fixed: true, ...classify(status, all, [], { usedText: `Available to ${plural(all.length, 'run')}.` }) }), all));
    }
  }
  const roles = arr(wf.aw.front.on?.roles).map(str);
  const open = roles.includes('all');
  const outputs = Object.keys(isObj(wf.aw.front['safe-outputs']) ? wf.aw.front['safe-outputs'] : {});
  return makeAgent({
    platform: 'github', kind: 'agentic-workflow', key: wf.path,
    name: str(wf.doc['run-name'] || wf.doc.name) || wf.path.split('/').pop(),
    vendor: `GitHub Agentic Workflows (${wf.aw.engine})`,
    repo: repo.name, path: wf.aw.source, line: 1,
    url: repo.url ? `${repo.url}/blob/${repo.defaultBranch}/${wf.aw.source}` : null,
    owner: resolveOwner(repo, wf.aw.source, 'github'),
    identity: 'GITHUB_TOKEN (github-actions[bot])',
    triggers: describeTriggers(wf.on, { isPublic: repo.public, fork: repo.forkPolicy, agent: { gated: !open, inputs: {} }, readsInput: true }),
    grants: [...grants.values()],
    usage: summarizeUsage(history, main.runs),
    notes: ['Compiled by gh-aw. Writes go through constrained safe outputs; edit the Markdown source to change them.', ...(outputs.length ? [`Safe outputs: ${outputs.join(', ')}.`] : [])],
  });
}

// ---------- hosted agents ----------

function copilotAgents(snap) {
  const policy = snap.org?.copilot;
  const out = [];
  for (const repo of snap.repos) {
    const setup = repo.files?.[COPILOT_SETUP];
    const enabled = policy?.enabled === 'all' || (policy?.enabled === 'selected' && arr(policy.repos).includes(repo.name));
    const history = repo.copilotHistory;
    if (!enabled && !setup && !history?.runs?.length) continue;
    const runs = arr(history?.runs);
    const status = history?.status || 'unavailable';
    const grants = [];
    for (const scope of ['contents', 'pull-requests', 'issues']) {
      const obs = observed(repo.activity, 'Copilot', scope, runs.map((run) => ({ run })));
      const used = obs?.hit || [];
      const possible = runs.filter((r) => !used.includes(r));
      grants.push(withRuns(grant({ kind: 'permission', name: scope, level: 'write', write: true, via: 'Copilot', fixed: true, ...classify(status, used, possible, { usedText: `Copilot made a matching change during ${plural(used.length, 'run')}.`, unusedText: 'Copilot did not run in the window.' }) }), used, possible));
    }
    let doc = null;
    try { doc = setup ? parseYaml(setup) : null; } catch { /* reported by collector */ }
    const job = doc?.jobs?.['copilot-setup-steps'];
    if (job?.permissions && normalizePerms(job.permissions)?.['id-token'] === 'write') {
      grants.push(withRuns(grant({ kind: 'permission', name: 'id-token', level: 'write', write: true, via: 'setup steps', fixed: true, ...classify(status, runs, []) }), runs));
    }
    const secrets = [
      ...arr(repo.agentSecrets).map((n) => [n, 'repository', `${repo.name}:agents:${n}`]),
      ...arr(repo.agentOrgSecrets).map((n) => [n, 'organization', `org:agents:${n}`]),
    ];
    for (const [name, scope, sharedKey] of secrets) {
      grants.push(withRuns(grant({ kind: 'secret', name, scope, sharedKey, ...classify(status, [], runs, { possibleText: `Exposed to ${plural(runs.length, 'run')}.`, unusedText: 'Copilot did not run in the window.' }) }), [], runs));
    }
    const notes = ['Copilot pushes only to its own branches, and a person must approve its pull requests.'];
    if (!enabled) notes.push(policy ? 'Found from repository evidence; the organization policy does not list this repository.' : 'Found from repository evidence; the organization policy could not be read.');
    if (repo.agentSecrets == null) notes.push('Agents secrets for this repository could not be read.');
    out.push(makeAgent({
      platform: 'github', kind: 'copilot', key: 'copilot', name: 'Copilot cloud agent', vendor: 'GitHub Copilot',
      repo: repo.name, path: setup ? COPILOT_SETUP : null,
      url: repo.url ? (setup ? `${repo.url}/blob/${repo.defaultBranch}/${COPILOT_SETUP}` : `${repo.url}/agents`) : null,
      owner: resolveOwner(repo, setup ? COPILOT_SETUP : '.github/copilot-instructions.md', 'github'),
      identity: 'Copilot',
      triggers: [{ event: 'assignment', who: 'People with write access', exposure: repo.public === false ? 'members' : 'outsider-input', privileged: true, detail: repo.public === false ? '' : 'Assigned issues and pull requests can contain text written by outsiders.' }],
      grants, usage: summarizeUsage(history, runs), notes,
    }));
  }
  return out;
}

function appAgents(snap) {
  return arr(snap.org?.installations).filter((i) => GITHUB_APPS[i.slug] && !i.suspended).map((i) => {
    const act = i.activity;
    const events = arr(act?.events);
    const grants = Object.entries(normalizePerms(i.permissions || {})).filter(([s]) => s !== 'metadata').map(([scope, level]) => {
      const write = level === 'write' || level === 'admin';
      if (!write) return grant({ kind: 'permission', name: scope, level, via: 'app', usage: 'n/a', evidence: 'Read access is not assessed.' });
      const hit = events.filter((e) => arr(e.scopes).includes(scope));
      const c = hit.length ? { usage: 'used', evidence: `${plural(hit.length, 'matching change')} observed.` }
        : { usage: 'unknown', evidence: 'GitHub does not expose full usage of app permissions.' };
      return withRuns(grant({ kind: 'permission', name: scope, level, write, via: 'app', ...c }), hit);
    });
    const all = i.selection === 'all';
    const anyPublic = snap.repos.some((r) => r.public && (all || !i.repos || i.repos.includes(r.name)));
    return makeAgent({
      platform: 'github', kind: 'app', key: `app-${i.slug}`, name: GITHUB_APPS[i.slug], vendor: GITHUB_APPS[i.slug],
      url: i.url || null, identity: `${i.slug}[bot] (GitHub App)`,
      coverage: { scope: all ? 'all' : i.repos ? 'selected' : 'unknown', repos: all ? snap.repos.map((r) => r.name) : arr(i.repos), note: !all && !i.repos ? 'Installed on selected repositories; the list is not visible to this token.' : null },
      triggers: [{ event: arr(i.events).slice(0, 6).join(', ') || 'app events', who: 'Controlled by the vendor', exposure: anyPublic ? 'outsider-input' : 'unknown', privileged: true, detail: anyPublic ? 'The app can read issues and pull requests on public repositories.' : 'Who can start the agent is decided by the vendor.' }],
      grants,
      usage: summarizeUsage(act, events, act ? 'Counts observed pull requests, issues, and comments by the app.' : 'App activity was not collected.'),
    });
  });
}

export function analyzeGithub(snap) {
  const agents = [];
  const consumers = []; // every use of a secret, agent or not
  const gaps = [];
  for (let repo of snap.repos) {
    if (!repo.orgSecrets && snap.org?.secrets) {
      // Repos without agents are not queried for secrets; assume org secrets with broad visibility apply.
      repo = { ...repo, orgSecrets: snap.org.secrets.filter((x) => x.visibility === 'all' || (x.visibility === 'private' && repo.public === false)).map((x) => x.name) };
    }
    const calledLocal = new Set();
    for (const text of Object.values(repo.files || {})) {
      for (const m of str(text).matchAll(/uses:\s*["']?\.\/([^\s"'#]+\.ya?ml)/g)) calledLocal.add(m[1]);
    }
    for (const [path, text] of Object.entries(repo.files || {})) {
      if (!isWorkflow(path) || path === COPILOT_SETUP) continue;
      // A reusable workflow that other workflows in this repository call is reviewed through those callers.
      if (calledLocal.has(path)) {
        try {
          const on = triggersOf(parseYaml(text)?.on);
          if (Object.keys(on).length && Object.keys(on).every((k) => k === 'workflow_call')) continue;
        } catch { /* fall through and report the parse error below */ }
      }
      let wf;
      try { wf = inspectWorkflow(path, text, repo.files, repo, gaps); } catch (e) { gaps.push({ scope: repo.name, what: path, reason: `Could not parse: ${e.message}` }); continue; }
      const found = !wf ? [] : wf.aw ? [analyzeAw(repo, wf)] : wf.jobs.filter((j) => j.agents.length).map((j) => analyzeJob(repo, wf, j));
      agents.push(...found);
      if (wf?.aw) continue;
      let doc = wf?.doc;
      if (!doc) { try { doc = parseYaml(text); } catch { continue; } }
      for (const [id, job] of Object.entries(isObj(doc?.jobs) ? doc.jobs : {})) {
        if (!isObj(job) || wf?.jobs.some((j) => j.agents.length && (j.id === id || j.id.startsWith(`${id}/`)))) continue;
        const envName = isObj(job.environment) ? str(job.environment.name) : str(job.environment);
        const names = job.secrets === 'inherit' ? uniq([...(repo.secrets || []), ...(repo.orgSecrets || [])]) : secretRefs([doc.env, job]);
        for (const n of names) consumers.push({ sharedKey: secretGrant(n, repo, envName).sharedKey, consumer: `${repo.name}/${path}#${id}` });
      }
    }
  }
  agents.push(...copilotAgents(snap), ...appAgents(snap));
  return { agents, consumers, gaps };
}
