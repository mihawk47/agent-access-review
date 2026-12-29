import { hash, slug } from './util.js';

/**
 * Shared shape produced by every platform analyzer.
 *
 * grant.usage:
 *   used           a past run needed it, or its effect was observed
 *   possibly-used  a past run could have used it and the evidence cannot rule that out
 *   unused         history is complete and no run could have used it
 *   unknown        history is missing or incomplete
 *
 * trigger.exposure:
 *   outsider-starts  someone without write access can start the agent
 *   outsider-input   someone without write access can supply text the agent reads
 *   members          only people with write access
 *   unknown
 */

export function makeAgent(a) {
  const key = [a.platform, a.kind, a.repo || '', a.path || '', a.key || a.name].join(':');
  const { key: _k, ...rest } = a;
  return {
    id: `${slug([a.platform, a.repo, a.key || a.name].filter(Boolean).join('-'))}-${hash(key).slice(0, 6)}`,
    repo: null, path: null, line: 1, url: null,
    owner: { owners: [], source: null },
    identity: null,
    coverage: { scope: 'single', repos: a.repo ? [a.repo] : [], note: null },
    triggers: [], grants: [], environment: null,
    usage: { status: 'unavailable', runs: null, lastRun: null, note: 'No run history was collected.', recent: [] },
    weakenedSafeguards: [], notes: [],
    ...rest,
  };
}

export function grant(g) {
  return { id: `${g.kind}:${g.via ? g.via + ':' : ''}${g.name}`, level: null, write: false, usage: 'unknown', evidence: '', ...g };
}

const RUNS = new WeakMap();
export const runsOf = (agent) => RUNS.get(agent.usage) || [];

export function summarizeUsage(history, runs, note) {
  if (!history || history.status === 'unavailable') {
    return { status: 'unavailable', runs: null, lastRun: null, note: note || history?.note || 'No run history was collected.', recent: [] };
  }
  const sorted = [...runs].sort((a, b) => String(b.at).localeCompare(String(a.at)));
  const u = {
    status: history.status, runs: runs.length, lastRun: sorted[0]?.at ?? null,
    note: note || history.note || null,
    recent: sorted.slice(0, 5).map(runRef),
  };
  RUNS.set(u, runs);
  return u;
}

export const runRef = (r) => ({ id: r.id, at: r.at, event: r.event ?? null, url: r.url ?? null });

/** Classify a grant from per-run evidence. */
export function classify(status, used, possible, { usedText, possibleText, unusedText } = {}) {
  if (used.length) return { usage: 'used', evidence: usedText || `Needed by ${plural(used.length, 'run')}.` };
  if (possible.length) return { usage: 'possibly-used', evidence: possibleText || `${plural(possible.length, 'run')} could have used it.` };
  if (status === 'complete') return { usage: 'unused', evidence: unusedText || 'No run in the window needed it.' };
  return { usage: 'unknown', evidence: status === 'partial' ? 'Not seen, but run history is incomplete.' : 'Run history is unavailable.' };
}

export const plural = (n, w, p = w + 's') => `${n} ${n === 1 ? w : p}`;

/**
 * Attach per-run evidence without serializing it. `runs` maps run id -> { run, level: 'used'|'possible' }.
 */
export function withRuns(g, used = [], possible = []) {
  Object.defineProperty(g, '_runs', { value: { used, possible }, enumerable: false, configurable: true });
  return g;
}
