const agentKey = (a) => `${a.platform}|${a.repo || ''}|${a.kind}|${a.name}`;
const findingKey = (f, agents) => {
  const a = agents.get(f.agentId);
  return `${f.rule}|${a ? agentKey(a) : f.repo || ''}|${f.path || ''}`;
};

/** Compare two review results. Accepts review objects, not snapshots. */
export function diffReviews(previous, current) {
  const prevAgents = new Map((previous.agents || []).map((a) => [agentKey(a), a]));
  const nextAgents = new Map((current.agents || []).map((a) => [agentKey(a), a]));
  const prevById = new Map((previous.agents || []).map((a) => [a.id, a]));
  const nextById = new Map((current.agents || []).map((a) => [a.id, a]));
  const addedAgents = [...nextAgents.keys()].filter((k) => !prevAgents.has(k)).map((k) => nextAgents.get(k));
  const removedAgents = [...prevAgents.keys()].filter((k) => !nextAgents.has(k)).map((k) => prevAgents.get(k));
  const grantChanges = [];
  for (const [k, next] of nextAgents) {
    const prev = prevAgents.get(k);
    if (!prev) continue;
    const before = new Map((prev.grants || []).map((g) => [g.id || g.name, g]));
    for (const g of next.grants || []) {
      const old = before.get(g.id || g.name);
      if (!old) grantChanges.push({ agent: k, grant: g.name, from: null, to: g.usage || g.level });
      else if (old.usage !== g.usage || old.level !== g.level) grantChanges.push({ agent: k, grant: g.name, from: `${old.level || ''} ${old.usage || ''}`.trim(), to: `${g.level || ''} ${g.usage || ''}`.trim() });
    }
  }
  const prevFindings = new Set((previous.findings || []).map((f) => findingKey(f, prevById)));
  const nextFindings = new Set((current.findings || []).map((f) => findingKey(f, nextById)));
  const addedFindings = (current.findings || []).filter((f) => !prevFindings.has(findingKey(f, nextById)));
  const resolvedFindings = (previous.findings || []).filter((f) => !nextFindings.has(findingKey(f, prevById)));
  return {
    addedAgents: addedAgents.map((a) => ({ id: a.id, name: a.name, repo: a.repo, platform: a.platform })),
    removedAgents: removedAgents.map((a) => ({ id: a.id, name: a.name, repo: a.repo, platform: a.platform })),
    grantChanges,
    addedFindings: addedFindings.map((f) => ({ rule: f.rule, severity: f.severity, message: f.message, repo: f.repo })),
    resolvedFindings: resolvedFindings.map((f) => ({ rule: f.rule, severity: f.severity, message: f.message, repo: f.repo })),
  };
}
