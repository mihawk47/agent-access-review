import { WRITE_ONLY } from './github/steps.js';
import { runRef, runsOf } from './model.js';
import { arr } from './util.js';

const MAX_LISTED = 20;

/**
 * Build a narrower policy for one agent.
 * confidence "high": history is complete and nothing needed the grant.
 * confidence "inferred": the grant was available but no sign of use was found; runs that had it are listed.
 */
export function propose(a, days) {
  const changes = [];
  const kept = [];
  const out = { status: 'no-change', changes, kept, impact: null, policy: null };
  if (a.inactive) { out.status = 'not-applicable'; out.reason = 'The agent has no active trigger.'; return out; }
  if (a.kind === 'app') { out.status = 'not-applicable'; out.reason = 'GitHub App permissions are defined by the vendor. Narrow the repositories the app can reach.'; return out; }
  if (a.usage.status !== 'complete') { out.status = 'insufficient-data'; out.reason = 'A proposal needs complete run history.'; return out; }

  const add = (g, action, to, confidence, reason) => changes.push({ grant: g?.id ?? null, target: g ? g.name : null, via: g?.via ?? null, action, from: g?.level ?? 'granted', to, confidence, reason });
  const idle = a.usage.runs === 0 && !a.target?.jobRuns;

  if (idle) {
    changes.push({ grant: null, target: a.name, via: null, action: 'disable', from: 'enabled', to: 'disabled', confidence: 'high', reason: `No runs in ${days} days. Keep it if it is meant for rare events.` });
  } else {
    for (const g of a.grants) {
      if (g.scope === 'missing' || g.usage === 'n/a') continue;
      const conf = g.usage === 'unused' ? 'high' : g.inferable ? 'inferred' : null;
      if (g.kind === 'permission' && g.write) {
        if (!conf) { if (g.usage !== 'used') kept.push({ target: g.name, reason: g.evidence }); continue; }
        if (g.fixed) kept.push({ target: g.name, reason: 'This grant is fixed by the platform or generated config.' });
        else add(g, WRITE_ONLY.has(g.name) ? 'remove' : 'downgrade', WRITE_ONLY.has(g.name) ? 'none' : 'read', conf, g.evidence);
      } else if (g.kind === 'secret' || g.kind === 'oidc') {
        if (['gitlab', 'bitbucket', 'azure'].includes(a.platform) && g.kind === 'secret') {
          if (g.referenced === false && conf === 'inferred') add(g, 'isolate', 'not exposed', conf, `${g.evidence} Scope it to the environments of the jobs that use it.`);
          else if (g.referenced && g.usage === 'used' && g.protected === false && a.target?.allRunsProtected) add(g, 'protect', 'protected', 'high', 'Every run was on a protected ref, so the variable can be protected.');
          else if (g.usage === 'unused' && g.referenced && !g.protected) add(g, 'remove', 'removed', 'high', g.evidence);
        } else if (g.usage === 'unused' && !g.fixed) add(g, 'remove', 'removed', 'high', g.evidence);
      }
    }
    if (a.kind === 'ci-job' || a.kind === 'pipeline-step' || a.kind === 'pipeline') {
      const unused = a.triggers.filter((t) => t.usage === 'unused').map((t) => t.event);
      const used = a.triggers.filter((t) => t.usage === 'used').map((t) => t.event);
      if (unused.length && used.length && !a.triggers.some((t) => t.usage === 'unknown')) {
        changes.push({ grant: null, target: 'pipeline sources', via: null, action: 'restrict-triggers', from: a.triggers.map((t) => t.event), to: used, confidence: 'high', reason: `No runs from ${unused.join(', ')} in ${days} days.` });
      }
    }
  }
  if (!changes.length) return out;
  out.status = 'proposed';
  out.impact = evaluate(a, changes);
  out.policy = toPolicy(a, changes);
  return out;
}

/** Replay recorded runs against a set of changes. */
export function evaluate(a, changes) {
  const fail = new Map();
  const maybe = new Map();
  const note = (m, r, why) => { const e = m.get(r.id) || { ...runRef(r), reasons: [] }; e.reasons.push(why); m.set(r.id, e); };
  for (const c of changes) {
    if (c.action === 'disable' || c.action === 'restrict-triggers') {
      for (const r of runsOf(a)) if (c.action === 'disable' || !arr(c.to).includes(r.event)) note(fail, r, c.action === 'disable' ? 'agent disabled' : `source ${r.event} removed`);
      continue;
    }
    if (c.action === 'protect') continue;
    const g = a.grants.find((x) => x.id === c.grant);
    if (!g?._runs) continue;
    for (const r of g._runs.used) note(fail, r, `needed ${g.name}`);
    for (const r of g._runs.possible) note(maybe, r, `had ${g.name}`);
  }
  for (const id of fail.keys()) maybe.delete(id);
  const top = (m) => [...m.values()].sort((x, y) => String(y.at).localeCompare(String(x.at))).slice(0, MAX_LISTED);
  return { evaluated: a.usage.runs ?? 0, wouldFail: fail.size, mayBeAffected: maybe.size, failedRuns: top(fail), affectedRuns: top(maybe) };
}

function toPolicy(a, changes) {
  const p = { agent: a.id, platform: a.platform, repository: a.repo, file: a.path };
  if (a.target?.job) p.job = a.target.job;
  if (changes.some((c) => c.action === 'disable')) { p.disable = true; return p; }
  if (a.platform === 'github' && a.target?.permissions && changes.some((c) => c.via === 'GITHUB_TOKEN')) {
    const perms = { ...a.target.permissions };
    for (const c of changes.filter((x) => x.action === 'downgrade' || (x.action === 'remove' && x.via === 'GITHUB_TOKEN'))) {
      if (c.to === 'none') delete perms[c.target]; else perms[c.target] = c.to;
    }
    p.permissions = perms;
  }
  const pick = (act) => changes.filter((c) => c.action === act).map((c) => c.target);
  const set = (k, v) => { if (v.length) p[k] = v; };
  set('remove_secrets', changes.filter((c) => c.action === 'remove' && !c.via).map((c) => c.target));
  set('protect_variables', pick('protect'));
  set('isolate_variables', pick('isolate'));
  const t = changes.find((c) => c.action === 'restrict-triggers');
  if (t) p.allowed_pipeline_sources = t.to;
  set('inferred_changes', changes.filter((c) => c.confidence === 'inferred').map((c) => c.target));
  return p;
}

/** Evaluate a reviewer-edited policy file against recorded history. */
export function evaluatePolicy(a, policy) {
  const changes = [];
  const errors = [];
  if (policy.disable) changes.push({ action: 'disable' });
  if (policy.permissions) {
    for (const g of a.grants.filter((x) => x.via === 'GITHUB_TOKEN' && x.write)) {
      if (policy.permissions[g.name] !== 'write') changes.push({ grant: g.id, action: 'downgrade' });
    }
  }
  for (const n of [...arr(policy.remove_secrets), ...arr(policy.isolate_variables)]) {
    const g = a.grants.find((x) => (x.kind === 'secret' || x.kind === 'oidc') && x.name === n);
    if (g) changes.push({ grant: g.id, action: 'remove' }); else errors.push(`Unknown secret: ${n}`);
  }
  if (policy.allowed_pipeline_sources) {
    if (['ci-job', 'pipeline-step', 'pipeline'].includes(a.kind)) changes.push({ action: 'restrict-triggers', to: policy.allowed_pipeline_sources });
    else errors.push('allowed_pipeline_sources applies only to CI jobs and pipeline steps');
  }
  return { agent: a.id, history: a.usage.status, ...evaluate(a, changes), errors };
}
