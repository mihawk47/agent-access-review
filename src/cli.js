import { SEVERITIES } from './review.js';

const clip = (v, n) => {
  const s = String(v ?? '');
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
};

const day = (d) => (d ? String(d).slice(0, 10) : '—');
const ownerOf = (a) => (a.owner?.owners?.length ? a.owner.owners.join(', ') : '—');
const runsOf = (u) => (u?.status === 'unavailable' || u?.runs == null ? '—' : `${u.status === 'partial' ? '≥' : ''}${u.runs}`);
const findingsOf = (review, agent) => review.findings.filter((f) => f.agentId === agent.id);
const topOf = (fs) => fs[0]?.severity || '—';
const grantsOf = (a) => (a.grants || []).filter((g) => g.usage !== 'n/a');

export function table(headers, rows) {
  if (!rows.length) return headers.join('  ');
  const widths = headers.map((h, i) => {
    const max = h === 'ID' ? 80 : 56;
    return Math.min(max, Math.max(h.length, ...rows.map((r) => clip(r[i], max).length)));
  });
  const line = (cols) => cols.map((c, i) => clip(c, widths[i]).padEnd(widths[i])).join('  ');
  return [line(headers), line(widths.map((w) => '-'.repeat(w))), ...rows.map(line)].join('\n');
}

export function matchAgents(review, query) {
  const agents = review.agents || [];
  if (!query) return agents;
  const exact = agents.filter((a) => a.id === query);
  if (exact.length) return exact;
  const q = String(query).toLowerCase();
  return agents.filter((a) => [a.id, a.name, a.repo, a.scope, a.vendor, a.path, a.platform, a.kind, ...(a.owner?.owners || []), ...(a.grants || []).map((g) => g.name)]
    .filter(Boolean).join(' ').toLowerCase().includes(q));
}

function sourceLine(s) {
  const repos = s.platform === 'mcp-inventory' ? `${s.repos} ${s.repos === 1 ? 'project' : 'projects'}` : `${s.repos} ${s.repos === 1 ? 'repository' : 'repositories'}`;
  const window = s.windowDays ? `, last ${s.windowDays} days` : '';
  return `${s.platform} ${s.scope} (${s.mode || 'api'}, ${repos}${window})`;
}

function printFindings(review, findings = review.findings) {
  if (!findings.length) {
    console.log('No findings.');
    return;
  }
  for (const f of findings) {
    const a = review.agents.find((x) => x.id === f.agentId);
    console.log(`[${f.severity}] ${f.rule}  ${f.repo || a?.scope || ''}  ${a?.name || f.path || ''}`.replace(/\s+/g, ' ').trimEnd());
    console.log(`  ${f.message}`);
  }
}

function printGaps(gaps) {
  if (!gaps.length) return;
  console.log('\nGaps');
  for (const g of gaps) console.log(`  ${g.scope ? `${g.scope}: ` : ''}${g.what}: ${g.reason}`);
}

function printWrote(out, review) {
  if (!out) return;
  console.log(`\nWrote ${out}/review.json`);
  console.log(`Wrote ${out}/findings.sarif`);
  console.log(`Wrote ${out}/report.html`);
  const n = (review.agents || []).filter((a) => a.proposal?.file).length;
  if (n) console.log(`Wrote ${out}/proposals/ (${n} ${n === 1 ? 'file' : 'files'})`);
  if (review.drift) console.log(`Wrote ${out}/drift.json`);
  if (review.sources?.some((s) => s.platform === 'mcp-inventory')) console.log(`Wrote ${out}/mcp-inventory.json`);
}

export function printCatalog(catalog) {
  console.log(`Catalog ${catalog.path} (${catalog.servers.length} ${catalog.servers.length === 1 ? 'server' : 'servers'})`);
  console.log(table(
    ['NAME', 'OWNER', 'TARGETS'],
    catalog.servers.map((s) => [s.name, s.owner || '—', s.targets.length ? s.targets.join(', ') : 'any target']),
  ));
}

export function printInventory(review, { out } = {}) {
  const servers = review.mcpServers.filter((m) => m.platform === 'mcp-inventory' || review.catalog);
  const source = review.sources.find((s) => s.platform === 'mcp-inventory');
  if (source) console.log(`MCP inventory for ${source.scope} (${servers.length} ${servers.length === 1 ? 'server' : 'servers'}, ${source.repos} ${source.repos === 1 ? 'project' : 'projects'})`);
  else console.log(`MCP servers (${servers.length})`);
  if (review.catalog) console.log(`Catalog ${review.catalog.path} (${review.catalog.servers} approved ${review.catalog.servers === 1 ? 'entry' : 'entries'})`);
  if (servers.length) {
    const headers = ['NAME', 'SCOPE', 'CLIENT', 'TARGET', 'CREDENTIALS', ...(review.catalog ? ['CATALOG'] : [])];
    console.log(table(headers, servers.map((s) => [
      s.name,
      s.scope || s.repo || '—',
      s.client || s.platform || '—',
      s.target || '—',
      [...(s.embeddedCredentials || []).map((v) => `${v} embedded`), ...(s.envVars || [])].join(', ') || '—',
      ...(review.catalog ? [s.approval || '—'] : []),
    ])));
  } else {
    console.log('No MCP servers found.');
  }
  if (review.findings.length) {
    console.log('\nFindings');
    printFindings(review);
  }
  printGaps(review.gaps);
  if (out) {
    console.log(`\nWrote ${out}/mcp-inventory.json`);
    console.log(`Wrote ${out}/review.json`);
    console.log(`Wrote ${out}/report.html`);
  }
}

export function printCatalogCheck(review) {
  const rows = review.mcpServers.map((s) => [s.name, s.target || '—', s.approval || '—', s.path || '—']);
  const approved = review.mcpServers.filter((s) => s.approval === 'approved').length;
  const unapproved = review.mcpServers.filter((s) => s.approval === 'unapproved').length;
  console.log(`Catalog ${review.catalog.path}`);
  if (rows.length) console.log(table(['NAME', 'TARGET', 'STATUS', 'PATH'], rows));
  else console.log('No MCP servers found.');
  console.log(`${approved} approved, ${unapproved} unapproved, ${review.gaps.length} ${review.gaps.length === 1 ? 'gap' : 'gaps'}`);
  for (const f of review.findings.filter((x) => x.rule === 'unapproved-mcp')) console.log(`  [medium] ${f.message}`);
}

export function printAgents(review, agents = review.agents, { heading = true } = {}) {
  if (heading) console.log(`${agents.length} ${agents.length === 1 ? 'agent' : 'agents'}`);
  if (!agents.length) {
    if (!heading) console.log('No agents found.');
    return;
  }
  console.log(table(
    ['ID', 'NAME', 'PLATFORM', 'REPO', 'OWNER', 'RUNS', 'FINDINGS'],
    agents.map((a) => {
      const fs = findingsOf(review, a);
      return [a.id, a.name, a.platform, a.repo || a.scope || '—', ownerOf(a), runsOf(a.usage), fs.length ? `${fs.length} ${topOf(fs)}` : '0'];
    }),
  ));
}

export function printAccess(review, agents = review.agents) {
  const rows = [];
  for (const a of agents) {
    for (const g of grantsOf(a)) {
      rows.push([a.name, g.name, g.level || (g.kind === 'secret' ? 'secret' : '—'), g.usage || '—', [g.via, g.scope].filter(Boolean).join(' · ') || '—']);
    }
  }
  console.log(rows.length ? table(['AGENT', 'GRANT', 'LEVEL', 'USAGE', 'SOURCE'], rows) : 'No write access or secrets found.');
}

export function printAgent(review, agent) {
  const fs = findingsOf(review, agent);
  const reads = (agent.grants || []).filter((g) => g.usage === 'n/a');
  console.log(`${agent.name}  ${agent.id}`);
  console.log(`${agent.platform} · ${agent.kind} · ${agent.repo || agent.scope || '—'}`);
  console.log(`Owner     ${ownerOf(agent)}${agent.owner?.source ? ` (${agent.owner.source})` : ''}`);
  console.log(`Acts as   ${agent.identity || '—'}`);
  console.log(`Location  ${agent.path || agent.url || agent.repo || agent.scope || '—'}`);
  console.log(`Activity  ${agent.usage?.status === 'unavailable' ? 'unknown' : `${runsOf(agent.usage)} runs, last ${day(agent.usage?.lastRun)}`}${agent.usage?.note ? ` (${agent.usage.note})` : ''}`);
  if (agent.triggers?.length) {
    console.log('\nWho can start it');
    console.log(table(
      ['TRIGGER', 'WHO', 'EXPOSURE', 'USAGE', 'NOTES'],
      agent.triggers.map((t) => [t.event, t.who, t.exposure, t.usage || '—', t.detail || '—']),
    ));
  }
  console.log('\nAccess and usage');
  printAccess(review, [agent]);
  if (reads.length) console.log(`Read access: ${reads.map((g) => g.name).join(', ')}`);
  if (agent.weakenedSafeguards?.length) {
    console.log('\nWeakened safeguards');
    for (const s of agent.weakenedSafeguards) console.log(`  ${s}`);
  }
  if (fs.length) {
    console.log('\nFindings');
    printFindings(review, fs);
  }
  const p = agent.proposal;
  console.log('\nProposed policy');
  if (p?.changes?.length) {
    console.log(table(
      ['CHANGE', 'TARGET', 'FROM', 'TO', 'BASIS'],
      p.changes.map((c) => [c.action, c.target || '—', Array.isArray(c.from) ? c.from.join(', ') : c.from, Array.isArray(c.to) ? c.to.join(', ') : c.to, c.confidence]),
    ));
    if (p.impact) console.log(`Replayed ${p.impact.evaluated} past ${p.impact.evaluated === 1 ? 'run' : 'runs'}: ${p.impact.wouldFail} would fail, ${p.impact.mayBeAffected} may be affected.`);
    if (p.file) console.log(`Policy file: ${p.file}`);
  } else {
    console.log(p?.reason || 'No reductions proposed.');
  }
  if (p?.kept?.length) console.log(`Kept because usage is uncertain: ${p.kept.map((k) => k.target).join(', ')}`);
  if (agent.notes?.length) {
    console.log('\nNotes');
    for (const n of agent.notes) console.log(`  ${n}`);
  }
}

export function printReview(review, { out } = {}) {
  const s = review.summary;
  for (const src of review.sources || []) console.log(sourceLine(src));
  console.log(`${s.agents} ${s.agents === 1 ? 'agent' : 'agents'}, ${s.mcpServers} MCP ${s.mcpServers === 1 ? 'server' : 'servers'}, ${s.proposals} ${s.proposals === 1 ? 'proposal' : 'proposals'}, ${s.gaps} ${s.gaps === 1 ? 'gap' : 'gaps'}`);
  console.log(SEVERITIES.map((k) => `${k}: ${s.findings[k]}`).join('  '));
  if (review.catalog) console.log(`Catalog ${review.catalog.path} (${review.catalog.servers} approved ${review.catalog.servers === 1 ? 'entry' : 'entries'})`);

  console.log('\nAgents');
  printAgents(review, review.agents, { heading: false });

  console.log('\nAccess');
  printAccess(review);

  if (review.mcpServers.length) {
    console.log('\nMCP servers');
    console.log(table(
      ['NAME', 'REPO', 'TARGET', 'TRUST', ...(review.catalog ? ['CATALOG'] : [])],
      review.mcpServers.map((m) => [
        m.name,
        m.repo || m.scope || '—',
        m.target || '—',
        mcpTrust(m),
        ...(review.catalog ? [m.approval || '—'] : []),
      ]),
    ));
  }

  console.log('\nFindings');
  printFindings(review);
  printGaps(review.gaps);

  const proposed = review.agents.filter((a) => a.proposal?.changes?.length);
  if (proposed.length) {
    console.log('\nProposals');
    for (const a of proposed) {
      const i = a.proposal.impact;
      console.log(`  ${a.name}: ${a.proposal.changes.length} ${a.proposal.changes.length === 1 ? 'change' : 'changes'}${i ? `, replayed ${i.evaluated} runs: ${i.wouldFail} would fail, ${i.mayBeAffected} may be affected` : ''}`);
    }
  }

  if (review.drift) {
    console.log('\nDrift');
    printDrift(review.drift);
  }

  printWrote(out, review);
  if (review.agents.length) console.log('\nInspect one agent: agent-access-review agent <id-or-name>');
}

export function printDrift(drift) {
  const n = (xs) => xs?.length || 0;
  console.log(`${n(drift.addedAgents)} added ${n(drift.addedAgents) === 1 ? 'agent' : 'agents'}, ${n(drift.removedAgents)} removed, ${n(drift.grantChanges)} grant ${n(drift.grantChanges) === 1 ? 'change' : 'changes'}, ${n(drift.addedFindings)} new ${n(drift.addedFindings) === 1 ? 'finding' : 'findings'}, ${n(drift.resolvedFindings)} resolved`);
  if (drift.addedAgents?.length) {
    console.log('\nAdded agents');
    console.log(table(['NAME', 'PLATFORM', 'REPO'], drift.addedAgents.map((a) => [a.name, a.platform, a.repo || '—'])));
  }
  if (drift.removedAgents?.length) {
    console.log('\nRemoved agents');
    console.log(table(['NAME', 'PLATFORM', 'REPO'], drift.removedAgents.map((a) => [a.name, a.platform, a.repo || '—'])));
  }
  if (drift.grantChanges?.length) {
    console.log('\nGrant changes');
    console.log(table(['AGENT', 'GRANT', 'FROM', 'TO'], drift.grantChanges.map((g) => [g.agent, g.grant, g.from || '—', g.to || '—'])));
  }
  if (drift.addedFindings?.length) {
    console.log('\nNew findings');
    for (const f of drift.addedFindings) console.log(`  [${f.severity}] ${f.rule}  ${f.repo || ''}  ${f.message}`.replace(/\s+/g, ' ').trimEnd());
  }
  if (drift.resolvedFindings?.length) {
    console.log('\nResolved findings');
    for (const f of drift.resolvedFindings) console.log(`  [${f.severity}] ${f.rule}  ${f.repo || ''}  ${f.message}`.replace(/\s+/g, ' ').trimEnd());
  }
}

export function printEvaluate(result) {
  console.log(`Agent ${result.agent}`);
  console.log(`History ${result.history}`);
  console.log(`Replayed ${result.evaluated} past ${result.evaluated === 1 ? 'run' : 'runs'}: ${result.wouldFail} would fail, ${result.mayBeAffected} may be affected.`);
  if (result.errors?.length) {
    console.log('\nErrors');
    for (const e of result.errors) console.log(`  ${e}`);
  }
  if (result.failedRuns?.length) {
    console.log('\nRuns that would fail');
    for (const r of result.failedRuns) console.log(`  ${day(r.at)} ${r.event || ''}  ${(r.reasons || []).join('; ')}`.replace(/\s+/g, ' ').trimEnd());
  }
  if (result.affectedRuns?.length) {
    console.log('\nRuns that may be affected');
    for (const r of result.affectedRuns) console.log(`  ${day(r.at)} ${r.event || ''}  ${(r.reasons || []).join('; ')}`.replace(/\s+/g, ' ').trimEnd());
  }
}

function mcpTrust(m) {
  const bits = [...(m.supplyChain || [])];
  if (m.host) bits.push(m.host);
  else if (m.package && m.pinned === false) bits.push(m.package);
  return bits.length ? uniqTrust(bits) : '—';
}

function uniqTrust(bits) {
  return [...new Set(bits)].join(', ');
}

export function matchMcpTargets(review, query) {
  const q = query ? String(query).toLowerCase() : '';
  const rows = [];
  const seen = new Set();
  for (const m of review.mcpServers || []) {
    const key = `${m.name}|${m.target}|${m.host || ''}|${m.package || ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const hay = [m.name, m.target, m.host, m.package, m.repo, m.path, ...(m.supplyChain || [])].filter(Boolean).join(' ').toLowerCase();
    if (q && !hay.includes(q)) continue;
    const repos = (review.mcpServers || []).filter((x) => x.name === m.name && x.target === m.target).map((x) => x.repo || x.project || x.scope).filter(Boolean);
    rows.push({ ...m, repos: [...new Set(repos)] });
  }
  return rows;
}

export function printMcpTargets(review, targets = matchMcpTargets(review)) {
  const s = review.summary || {};
  console.log(`${targets.length} MCP ${targets.length === 1 ? 'target' : 'targets'}, ${s.mcpHosts || 0} remote ${s.mcpHosts === 1 ? 'host' : 'hosts'}, ${s.unpinnedMcp || 0} unpinned, ${s.remoteMcp || 0} remote`);
  if (!targets.length) return;
  console.log(table(
    ['NAME', 'HOST', 'PACKAGE', 'PINNED', 'TRUST', 'REPOS'],
    targets.map((m) => [m.name, m.host || '—', m.package || '—', m.pinned == null ? '—' : m.pinned ? 'yes' : 'no', mcpTrust(m), (m.repos || []).join(', ') || '—']),
  ));
}

export function printFindingsList(review) {
  console.log(`${review.findings.length} ${review.findings.length === 1 ? 'finding' : 'findings'}`);
  printFindings(review);
  printGaps(review.gaps);
}
