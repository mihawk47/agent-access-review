import { analyzeAzure } from './azure/analyze.js';
import { analyzeBitbucket } from './bitbucket/analyze.js';
import { analyzeGithub } from './github/analyze.js';
import { analyzeGitlab } from './gitlab/analyze.js';
import { matchCatalog } from './mcp-catalog.js';
import { plural } from './model.js';
import { propose } from './propose.js';
import { arr, hash, isForgeToken, isModelKey, uniq } from './util.js';

export const RULES = {
  'untrusted-input': { title: 'Outsider-written text reaches a privileged agent', help: 'Limit who can start the agent, stop passing event text into its prompt, or remove its write access and secrets.' },
  'unused-write': { title: 'Write access was not used', help: 'Remove or downgrade write access the agent has not needed.' },
  'shared-secret': { title: 'Secret is shared with other automation', help: 'Give the agent its own narrowly scoped credential.' },
  'no-owner': { title: 'Agent has no owner', help: 'Assign an accountable owner, for example with a CODEOWNERS entry.' },
  'exposed-credentials': { title: 'Unrelated credentials are exposed to the agent', help: 'Scope unrelated CI/CD variables to the environments that need them, or protect them.' },
  'weakened-safeguards': { title: 'Agent safeguards are turned off', help: 'Restore the sandbox or permission checks and allow only the tools the task needs.' },
  'broad-access': { title: 'Agent has broad access', help: 'Restrict the agent to the repositories and role it needs.' },
  'idle-agent': { title: 'Agent did not run in the review window', help: 'Confirm the agent is still needed or remove it.' },
  'embedded-credential': { title: 'Credential is stored in an MCP config', help: 'Rotate the credential and load it from the environment.' },
  'local-only-mcp': { title: 'MCP server is configured only on this machine or project', help: 'Confirm the server is approved, and commit or remove project configs that should be shared.' },
  'unapproved-mcp': { title: 'MCP server is not in the approved catalog', help: 'Remove the server, or add its name and target to the approved catalog after review.' },
  'unpinned-mcp': { title: 'MCP server package is not pinned', help: 'Pin the package version, or replace it with an approved internal build. An unpinned install is a supply-chain trust boundary.' },
  'third-party-mcp': { title: 'MCP server talks to a remote host', help: 'Treat this host as a trust boundary. Prefer an allowlisted internal MCP gateway. A compromise of that server can put untrusted tool results into the agent context.' },
};
export const SEVERITIES = ['critical', 'high', 'medium', 'low'];

const live = (g) => g.scope !== 'missing';
const isWrite = (g) => g.write && g.kind !== 'oidc';

export function review(snapshots, { now, catalog } = {}) {
  const list = arr(snapshots);
  const agents = [];
  const mcp = [];
  const gaps = [];
  const findings = [];
  const sources = [];

  for (const snap of list) {
    if (snap.platform === 'mcp-inventory') {
      for (const g of arr(snap.gaps)) gaps.push({ platform: snap.platform, ...g });
      sources.push({ platform: snap.platform, scope: snap.scope, collectedAt: snap.collectedAt, windowDays: 0, repos: arr(snap.projects).length, mode: 'local' });
      for (const s of arr(snap.servers)) {
        mcp.push({ platform: snap.platform, repo: s.project || s.scope || snap.scope, path: s.path, ...s });
        if (s.embeddedCredentials?.length) {
          const message = `MCP server "${s.name}" has a literal credential in ${s.embeddedCredentials.join(', ')}.`;
          findings.push({ id: hash(`${s.path}|${s.name}|${message}`), rule: 'embedded-credential', severity: 'high', title: RULES['embedded-credential'].title, agentId: null, platform: snap.platform, repo: s.project || snap.scope, path: s.path, line: 1, message, evidence: [] });
        }
        addMcpSupplyChain(findings, s, { platform: snap.platform, repo: s.project || snap.scope, path: s.path });
      }
      continue;
    }
    const analyze = { github: analyzeGithub, gitlab: analyzeGitlab, bitbucket: analyzeBitbucket, azure: analyzeAzure }[snap.platform];
    if (!analyze) throw new Error(`Unknown platform: ${snap.platform}`);
    const res = analyze(snap);
    const days = snap.windowDays || 90;
    for (const g of [...arr(snap.gaps), ...res.gaps]) gaps.push({ platform: snap.platform, ...g });
    sources.push({ platform: snap.platform, scope: snap.scope, collectedAt: snap.collectedAt, windowDays: days, repos: snap.repos.length, mode: snap.mode || 'api' });

    const users = new Map();
    const use = (k, who) => { if (!users.has(k)) users.set(k, new Set()); users.get(k).add(who); };
    for (const c of res.consumers) use(c.sharedKey, c.consumer);
    const label = (a) => `${a.repo || snap.scope}: ${a.name}`;
    for (const a of res.agents) for (const g of a.grants) if (g.sharedKey && g.referenced !== false && live(g)) use(g.sharedKey, label(a));

    for (const a of res.agents) {
      a.scope = snap.scope;
      const add = (rule, severity, message, evidence = []) => findings.push({ id: hash(`${a.id}|${rule}|${message}`), rule, severity, title: RULES[rule].title, agentId: a.id, platform: a.platform, repo: a.repo, path: a.path, line: a.line, message, evidence });
      if (!a.inactive) assess(a, add, { days, users, label, local: snap.mode === 'local' });
      a.proposal = propose(a, days);
      agents.push(a);
    }
    for (const repo of snap.repos) {
      for (const [path, servers] of Object.entries(repo.mcp || {})) {
        for (const s of servers) {
          mcp.push({ platform: snap.platform, repo: repo.name, path, ...s });
          if (s.embeddedCredentials?.length) {
            const message = `MCP server "${s.name}" has a literal credential in ${s.embeddedCredentials.join(', ')}.`;
            findings.push({ id: hash(`${repo.name}|${path}|${message}`), rule: 'embedded-credential', severity: 'high', title: RULES['embedded-credential'].title, agentId: null, platform: snap.platform, repo: repo.name, path, line: 1, message, evidence: [] });
          }
          addMcpSupplyChain(findings, s, { platform: snap.platform, repo: repo.name, path, publicRepo: repo.public === true || repo.visibility === 'public' });
        }
      }
    }
  }
  const scanned = mcp.filter((m) => m.platform !== 'mcp-inventory');
  for (const s of mcp.filter((m) => m.platform === 'mcp-inventory' && m.scope === 'project')) {
    if (scanned.some((m) => m.name === s.name && m.target === s.target)) continue;
    const message = `MCP server "${s.name}" is configured only for ${s.project || 'one project'} and was not seen in a repository scan.`;
    findings.push({ id: hash(`${s.path}|${s.name}|local`), rule: 'local-only-mcp', severity: 'low', title: RULES['local-only-mcp'].title, agentId: null, platform: s.platform, repo: s.project || s.repo, path: s.path, line: 1, message, evidence: [s.target].filter(Boolean) });
  }
  if (catalog) {
    for (const s of mcp) {
      const hit = matchCatalog(s, catalog);
      s.approval = hit.approved ? 'approved' : 'unapproved';
      s.catalogOwner = hit.owner;
      if (hit.approved) continue;
      findings.push({ id: hash(`${s.path}|${s.name}|${s.target}|unapproved`), rule: 'unapproved-mcp', severity: 'medium', title: RULES['unapproved-mcp'].title, agentId: null, platform: s.platform, repo: s.project || s.repo, path: s.path, line: 1, message: hit.reason, evidence: [s.target].filter(Boolean) });
    }
  }
  findings.sort((x, y) => SEVERITIES.indexOf(x.severity) - SEVERITIES.indexOf(y.severity));
  const bySev = Object.fromEntries(SEVERITIES.map((s) => [s, findings.filter((f) => f.severity === s).length]));
  return {
    schemaVersion: 1, generatedAt: now || new Date().toISOString(), sources,
    summary: {
      agents: agents.length, mcpServers: mcp.length, findings: bySev, gaps: gaps.length, proposals: agents.filter((a) => a.proposal.changes.length).length,
      mcpHosts: uniq(mcp.map((m) => m.host).filter(Boolean)).length,
      unpinnedMcp: mcp.filter((m) => m.supplyChain?.includes('unpinned')).length,
      remoteMcp: mcp.filter((m) => m.supplyChain?.includes('remote')).length,
      byPlatform: Object.fromEntries([...new Set(sources.map((s) => s.platform))].map((p) => [p, { agents: agents.filter((a) => a.platform === p).length, findings: findings.filter((f) => f.platform === p).length }])),
    },
    disclaimer: 'This review describes configured access and observed activity. An agent with no findings has not been certified safe.',
    catalog: catalog ? { path: catalog.path, servers: catalog.servers.length } : null,
    agents, mcpServers: mcp, findings, gaps,
  };
}

function addMcpSupplyChain(findings, s, { platform, repo, path, publicRepo = false }) {
  const chain = arr(s.supplyChain);
  if (chain.includes('unpinned')) {
    const message = `MCP server "${s.name}" installs ${s.package} without a pinned version. A substituted release of that package would run with this client's privileges.`;
    findings.push({ id: hash(`${repo}|${path}|${s.name}|unpinned`), rule: 'unpinned-mcp', severity: publicRepo ? 'high' : 'medium', title: RULES['unpinned-mcp'].title, agentId: null, platform, repo, path, line: 1, message, evidence: [s.target].filter(Boolean) });
  }
  if (chain.includes('remote')) {
    const message = `MCP server "${s.name}" connects to ${s.host}. If that server is compromised, its tool descriptions and results are untrusted input to the agent.`;
    findings.push({ id: hash(`${repo}|${path}|${s.name}|remote`), rule: 'third-party-mcp', severity: publicRepo ? 'high' : 'medium', title: RULES['third-party-mcp'].title, agentId: null, platform, repo, path, line: 1, message, evidence: [s.host || s.target].filter(Boolean) });
  }
}

function assess(a, add, { days, users, label, local }) {
  const grants = a.grants.filter(live);
  const writes = grants.filter(isWrite);
  const oidc = grants.filter((g) => g.kind === 'oidc' || g.name === 'id-token');
  const secrets = grants.filter((g) => g.kind === 'secret' && !isModelKey(g.name));
  const name = (g) => (g.kind === 'permission' ? `${g.name}: ${g.level}` : g.name);
  const hosted = ['copilot', 'app', 'duo-flow'].includes(a.kind);

  // Untrusted input
  const exposed = a.triggers.filter((t) => t.privileged && (t.exposure === 'outsider-starts' || t.exposure === 'outsider-input'));
  const reachable = (g) => !(g.protected === true && g.usage === 'unused');
  const priv = uniq([...writes, ...oidc, ...secrets].filter(reachable).map(name));
  if (exposed.length && priv.length) {
    const starts = exposed.some((t) => t.exposure === 'outsider-starts');
    const injected = exposed.some((t) => /inserted directly/.test(t.detail));
    const code = writes.some((g) => /contents|repository|project role|workflows|administration/.test(g.name) || g.forgeToken || isForgeToken(g.name)) || secrets.some((g) => isForgeToken(g.name));
    let sev = starts ? (code || a.weakenedSafeguards.length || injected ? 'critical' : 'high') : (code || secrets.length) && (injected || a.weakenedSafeguards.length) ? 'high' : 'medium';
    if (hosted) sev = 'low';
    const events = uniq(exposed.map((t) => t.event)).join(', ');
    add('untrusted-input', sev, `${starts ? 'People without write access can start this agent' : 'This agent reads text that people without write access can write'} (${events}) while it holds ${priv.slice(0, 5).join(', ')}${priv.length > 5 ? ` and ${priv.length - 5} more` : ''}.`, uniq(exposed.map((t) => t.detail).filter(Boolean)));
  }

  // Unused write
  const idle = a.usage.status === 'complete' && a.usage.runs === 0;
  const unused = [...writes, ...oidc].filter((g, i, xs) => g.usage === 'unused' && xs.indexOf(g) === i);
  if (idle && a.kind !== 'app') {
    add('idle-agent', unused.length ? 'medium' : 'low', `No runs in the last ${days} days${unused.length ? `, yet it keeps ${unused.map(name).slice(0, 5).join(', ')}` : ''}.`);
  } else if (unused.length) {
    add('unused-write', unused.some((g) => g.name === 'contents') ? 'high' : 'medium', `${unused.map(name).join(', ')} ${unused.length === 1 ? 'was' : 'were'} not needed by any run in the last ${days} days.`, uniq(unused.map((g) => g.evidence)));
  }

  // Shared secrets
  for (const g of grants.filter((x) => x.kind === 'secret' && x.referenced !== false)) {
    const others = [...(users.get(g.sharedKey) || [])].filter((u) => u !== label(a));
    const wide = ['organization', 'group', 'instance', 'workspace', 'project'].includes(g.scope);
    if (!others.length && !wide) continue;
    if (isModelKey(g.name) && !others.length) continue;
    const sensitive = isForgeToken(g.name) || /PRIVATE_KEY|AWS|PROD|DEPLOY|ADMIN/i.test(g.name);
    const sev = isModelKey(g.name) ? 'low' : sensitive ? 'high' : 'medium';
    add('shared-secret', sev, `${g.name} is ${others.length ? `also used by ${plural(others.length, 'other consumer')}` : `a ${g.scope}-level secret available beyond this agent`}.`, others.slice(0, 10));
  }

  // Incidental exposure (GitLab)
  const incidental = secrets.filter((g) => g.referenced === false && g.usage !== 'unused');
  if (incidental.length) add('exposed-credentials', incidental.some((g) => !g.protected) ? 'high' : 'medium', `${plural(incidental.length, 'credential')} the job never references ${incidental.length === 1 ? 'is' : 'are'} injected into its environment.`, incidental.map((g) => `${g.name} (${g.scope}${g.protected ? ', protected' : ''})`));

  if (a.weakenedSafeguards.length) add('weakened-safeguards', writes.length || secrets.length ? 'high' : 'medium', 'The agent runs with reduced safeguards.', a.weakenedSafeguards);

  // Breadth
  if (a.kind === 'app' && a.coverage.scope === 'all' && writes.length) add('broad-access', 'medium', `Installed on every repository with write access to ${writes.map((g) => g.name).slice(0, 6).join(', ')}.`);
  const role = grants.find((g) => g.name === 'project role' && /Maintainer|Owner/.test(g.level));
  if (role) add('broad-access', 'high', `The service account has the ${role.level} role; Developer is the documented minimum.`);
  const tok = grants.find((g) => g.forgeToken && /Maintainer|Owner/.test(g.level || ''));
  if (tok) add('broad-access', 'medium', `${tok.name} carries ${tok.level}.`);
  if (a.notes.some((n) => n.includes('default (permissive)'))) add('broad-access', 'medium', 'No permissions block is declared, so the job inherits the permissive default token.');

  if (!a.owner.owners.length && !local) add('no-owner', hosted || a.kind === 'app' ? 'low' : 'medium', 'No CODEOWNERS entry or identifiable last editor.');
}
