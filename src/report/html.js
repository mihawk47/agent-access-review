import { RULES, SEVERITIES } from '../review.js';

const e = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const link = (url, text) => (/^https?:\/\//i.test(url || '') ? `<a href="${e(url)}" rel="noreferrer">${e(text)}</a>` : e(text));
const day = (d) => (d ? String(d).slice(0, 10) : '—');
const PLAT = { github: 'GitHub', gitlab: 'GitLab', bitbucket: 'Bitbucket', azure: 'Azure DevOps', 'mcp-inventory': 'MCP inventory' };
const KIND = { workflow: 'Actions workflow', 'agentic-workflow': 'Agentic workflow', copilot: 'Hosted agent', app: 'GitHub App', 'ci-job': 'CI/CD job', 'duo-external': 'Duo external agent', 'duo-flow': 'Duo flow', 'pipeline-step': 'Pipeline step', pipeline: 'Pipeline' };
const USAGE = { used: 'Used', 'possibly-used': 'Possibly used', unused: 'Unused', unknown: 'Unknown', 'n/a': '—' };
const EXPO = { 'outsider-starts': ['Outsiders can start', 'bad'], 'outsider-input': ['Outsider input', 'warn'], members: ['Members only', ''], unknown: ['Unknown', 'unk'] };
const OWNER = { codeowners: 'CODEOWNERS', 'last-editor': 'last editor', creator: 'creator' };
const ACTION = { disable: 'Disable agent', downgrade: 'Downgrade', remove: 'Remove', protect: 'Protect variable', isolate: 'Isolate variable', 'restrict-triggers': 'Restrict triggers' };

const tag = (t, c = '') => `<span class="tag ${c}">${e(t)}</span>`;
const usageTag = (u) => tag(USAGE[u] || u, { used: 'ok', 'possibly-used': 'warn', unused: 'bad', unknown: 'unk' }[u] || '');
const table = (heads, rows) => `<div class="tw"><table><thead><tr>${heads.map((h) => `<th>${e(h)}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
const list = (xs) => (xs.length ? `<ul>${xs.map((x) => `<li>${e(x)}</li>`).join('')}</ul>` : '');
const val = (v) => e(Array.isArray(v) ? v.join(', ') : v);

function coverage(c) {
  if (c.scope === 'all') return `All repositories (${c.repos.length} seen)`;
  if (c.scope === 'unknown') return 'Unknown';
  return c.repos.length > 3 ? `${c.repos.slice(0, 3).join(', ')} +${c.repos.length - 3}` : c.repos.join(', ');
}
function runsText(u) {
  if (u.status === 'unavailable') return 'No data';
  return `${u.status === 'partial' ? '≥' : ''}${u.runs}`;
}

function grantRow(g) {
  const meta = [g.via, g.scope && `${g.scope}`, g.protected && 'protected', g.referenced === false && 'not referenced'].filter(Boolean).join(' · ');
  return [`<code>${e(g.name)}</code>`, e(g.level || (g.kind === 'secret' ? 'secret' : '')), e(meta), usageTag(g.usage), e(g.evidence)];
}

function impact(i) {
  const rows = (rs) => `<ul class="runs">${rs.map((r) => `<li>${link(r.url, `${day(r.at)} ${r.event || ''}`)} — ${e(r.reasons.join('; '))}</li>`).join('')}</ul>`;
  return `<p class="impact">Replayed against ${i.evaluated} past ${i.evaluated === 1 ? 'run' : 'runs'}: <b>${i.wouldFail}</b> would fail, <b>${i.mayBeAffected}</b> may be affected.</p>`
    + (i.failedRuns.length ? `<details><summary>Runs that would fail</summary>${rows(i.failedRuns)}</details>` : '')
    + (i.affectedRuns.length ? `<details><summary>Runs that may be affected${i.mayBeAffected > i.affectedRuns.length ? ` (latest ${i.affectedRuns.length})` : ''}</summary>${rows(i.affectedRuns)}</details>` : '');
}

function agentCard(a, fs) {
  const top = fs[0]?.severity || 'none';
  const main = a.grants.filter((g) => g.usage !== 'n/a');
  const reads = a.grants.filter((g) => g.usage === 'n/a');
  const p = a.proposal;
  const owner = a.owner.owners.length ? `${e(a.owner.owners.join(', '))} <span class="muted">(${e(OWNER[a.owner.source] || a.owner.source)})</span>` : '<span class="badt">No owner</span>';
  const search = [a.name, a.vendor, a.repo, a.path, ...a.owner.owners, ...a.grants.map((g) => g.name)].join(' ').toLowerCase();
  const hasTrigUsage = a.triggers.some((t) => t.usage);
  return `<details class="agent" id="${e(a.id)}" data-platform="${e(a.platform)}" data-sev="${top}" data-q="${e(search)}">
<summary><span class="dot ${top}" title="${top}"></span><span class="an"><b>${e(a.name)}</b><span class="muted">${e(a.vendor)} · ${e(KIND[a.kind] || a.kind)}</span></span>
<span class="ar">${tag(PLAT[a.platform], a.platform)} ${e(a.repo || a.scope)}</span><span class="ao">${owner}</span><span class="num" data-unit="${a.usage.runs == null ? '' : ' runs'}">${e(runsText(a.usage))}</span><span class="num">${fs.length ? tag(String(fs.length), top) : '0'}</span></summary>
<div class="body">
<dl><dt>Location</dt><dd>${link(a.url, a.path || a.url || a.repo || a.scope)}</dd><dt>Acts as</dt><dd>${e(a.identity)}</dd>
<dt>Repositories</dt><dd>${e(coverage(a.coverage))}${a.coverage.note ? ` <span class="muted">${e(a.coverage.note)}</span>` : ''}</dd>
${a.environment ? `<dt>Environment</dt><dd>${e(a.environment.name)} <span class="muted">${a.environment.protected == null ? '(protection unknown)' : a.environment.protected ? '(protected)' : '(no approval protection)'}</span></dd>` : ''}
<dt>Activity</dt><dd>${a.usage.status === 'unavailable' ? 'Unknown' : `${e(runsText(a.usage))} runs, last ${e(day(a.usage.lastRun))}`}${a.usage.note ? ` <span class="muted">${e(a.usage.note)}</span>` : ''}</dd></dl>
${fs.length ? `<h4>Findings</h4>${fs.map((f) => `<div class="f ${f.severity}">${tag(f.severity, f.severity)} <b>${e(f.title)}</b><p>${e(f.message)}</p>${list(f.evidence)}<p class="muted">${e(RULES[f.rule].help)}</p></div>`).join('')}` : ''}
<h4>Who can start it</h4>${table(['Trigger', 'Who', 'Exposure', ...(hasTrigUsage ? ['Usage'] : []), 'Notes'], a.triggers.map((t) => [`<code>${e(t.event)}</code>`, e(t.who), tag(...EXPO[t.exposure]) + (t.privileged ? '' : ' ' + tag('no credentials')), ...(hasTrigUsage ? [usageTag(t.usage)] : []), e(t.detail)]))}
<h4>Access and usage</h4>${main.length ? table(['Grant', 'Level', 'Source', 'Usage', 'Evidence'], main.map(grantRow)) : '<p class="muted">No write access or secrets found.</p>'}
${reads.length ? `<p class="muted">Read access: ${reads.map((g) => `<code>${e(g.name)}</code>`).join(' ')}</p>` : ''}
${a.weakenedSafeguards.length ? `<h4>Weakened safeguards</h4>${list(a.weakenedSafeguards)}` : ''}
<h4>Proposed policy</h4>${p.changes.length ? table(['Change', 'Target', 'From', 'To', 'Basis', 'Why'], p.changes.map((c) => [e(ACTION[c.action] || c.action), `<code>${e(c.target)}</code>`, val(c.from), val(c.to), tag(c.confidence === 'high' ? 'Observed' : 'Inferred', c.confidence === 'high' ? 'ok' : 'warn'), e(c.reason)])) + impact(p.impact) + (p.file ? `<p><a href="${e(p.file)}">Open policy file</a></p>` : '') : `<p class="muted">${e(p.reason || 'No reductions proposed.')}</p>`}
${p.kept.length ? `<p class="muted">Kept because usage is uncertain: ${p.kept.map((k) => `<code>${e(k.target)}</code>`).join(' ')}</p>` : ''}
${a.usage.recent.length ? `<h4>Recent activity</h4><ul class="runs">${a.usage.recent.map((r) => `<li>${link(r.url, `${day(r.at)} ${r.event || ''}`)}</li>`).join('')}</ul>` : ''}
${a.notes.length ? `<div class="muted notes">${list(a.notes)}</div>` : ''}
</div></details>`;
}

const CSS = `
:root{--bg:#f6f7f9;--card:#fff;--fg:#1c2330;--mut:#667085;--line:#e3e6eb;--bad:#b42318;--badbg:#fdecea;--warn:#93560a;--warnbg:#fdf1dc;--ok:#17693f;--okbg:#e3f4ea;--acc:#2f5bd3}
@media(prefers-color-scheme:dark){:root{--bg:#12151b;--card:#1a1e26;--fg:#e6e9ef;--mut:#98a2b3;--line:#2c323d;--bad:#ff8f85;--badbg:#3d1f1f;--warn:#f0b860;--warnbg:#3a2c15;--ok:#6fd29c;--okbg:#173326;--acc:#8fb0ff}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:14px/1.5 system-ui,-apple-system,Segoe UI,sans-serif}
main{max-width:1180px;margin:auto;padding:28px 20px 60px}h1{font-size:24px;margin:0 0 4px}h2{font-size:17px;margin:32px 0 10px}h4{margin:20px 0 8px;font-size:13px;text-transform:uppercase;letter-spacing:.04em;color:var(--mut)}
a{color:var(--acc)}code{font:12.5px ui-monospace,Menlo,monospace;overflow-wrap:anywhere}.muted{color:var(--mut)}.badt{color:var(--bad)}
.stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:10px;margin:20px 0}.stat{background:var(--card);border:1px solid var(--line);border-radius:8px;padding:12px 14px}.stat b{display:block;font-size:24px}
.tag{display:inline-block;padding:0 7px;border-radius:10px;font-size:12px;background:var(--line);white-space:nowrap}.tag.bad,.tag.critical,.tag.high{background:var(--badbg);color:var(--bad)}.tag.critical{background:var(--bad);color:var(--card)}.tag.warn,.tag.medium{background:var(--warnbg);color:var(--warn)}.tag.ok{background:var(--okbg);color:var(--ok)}.tag.unk{border:1px dashed var(--mut);background:none}
.bar{display:flex;flex-wrap:wrap;gap:8px;margin-bottom:10px}input,select,button{font:inherit;padding:6px 10px;border:1px solid var(--line);border-radius:6px;background:var(--card);color:var(--fg)}input{flex:1;min-width:200px}
.agent,.box{background:var(--card);border:1px solid var(--line);border-radius:8px;margin-bottom:6px}.box{padding:4px 14px}
.agent>summary,.head{display:grid;grid-template-columns:12px minmax(0,2.2fr) minmax(0,1.8fr) minmax(0,1.5fr) 70px 70px;gap:12px;align-items:center;padding:10px 14px;cursor:pointer;list-style:none}.agent>summary::-webkit-details-marker{display:none}
.head{cursor:default;color:var(--mut);font-size:12px;padding-top:0;padding-bottom:4px}.an{display:flex;flex-direction:column}.an .muted{font-size:12.5px}.ar,.ao{overflow-wrap:anywhere}.num{text-align:right}
.dot{width:10px;height:10px;border-radius:50%;background:var(--line)}.dot.critical,.dot.high{background:var(--bad)}.dot.medium{background:#d98a1c}.dot.low{background:var(--mut)}
.body{border-top:1px solid var(--line);padding:14px 18px 18px}dl{display:grid;grid-template-columns:120px 1fr;gap:4px 12px;margin:0}dt{color:var(--mut)}dd{margin:0;overflow-wrap:anywhere}
.tw{overflow-x:auto}table{border-collapse:collapse;width:100%}th,td{text-align:left;vertical-align:top;padding:6px 10px 6px 0;border-bottom:1px solid var(--line)}th{font-weight:600;color:var(--mut);font-size:12.5px}
.f{border-left:3px solid var(--mut);padding:4px 12px;margin:8px 0}.f.critical,.f.high{border-color:var(--bad)}.f.medium{border-color:#d98a1c}.f p{margin:4px 0}ul{margin:4px 0;padding-left:20px}.notes{margin-top:16px}
.gaps{border-left:3px solid #d98a1c;padding:8px 14px}[hidden]{display:none!important}
@media(max-width:760px){.agent>summary{grid-template-columns:12px 1fr 60px}.ar,.ao{grid-column:2}.head{display:none}.agent>summary .num:nth-child(5){grid-row:1;grid-column:3}.agent>summary .num:nth-child(5)::after{content:attr(data-unit);font-size:11px;color:var(--mut)}.agent>summary .num:last-child{grid-row:2;grid-column:3}dl{grid-template-columns:1fr}dd{margin-bottom:6px}}
@media print{.bar{display:none}}`;

const JS = `
const q=document.getElementById('q'),pl=document.getElementById('pl'),sv=document.getElementById('sv'),cards=[...document.querySelectorAll('.agent')],order=['critical','high','medium','low','none'];
function apply(){let n=0;for(const c of cards){const ok=(!pl.value||c.dataset.platform===pl.value)&&(!sv.value||order.indexOf(c.dataset.sev)<=order.indexOf(sv.value))&&c.dataset.q.includes(q.value.toLowerCase());c.hidden=!ok;if(ok)n++}document.getElementById('count').textContent=n+' shown'}
[q,pl,sv].forEach(x=>x.addEventListener('input',apply));apply();
document.getElementById('ex').onclick=function(){const open=this.textContent==='Expand all';cards.forEach(c=>{if(!c.hidden)c.open=open});this.textContent=open?'Collapse all':'Expand all'};
function jump(){const c=document.getElementById(location.hash.slice(1));if(c&&c.classList.contains('agent')){if(c.hidden){q.value=pl.value=sv.value='';apply()}c.open=true;c.scrollIntoView()}}
addEventListener('hashchange',jump);jump();`;

export function renderHtml(r) {
  const by = new Map(r.agents.map((a) => [a.id, []]));
  for (const f of r.findings) by.get(f.agentId)?.push(f);
  const rank = (a) => { const f = by.get(a.id)[0]; return f ? SEVERITIES.indexOf(f.severity) : 9; };
  const agents = [...r.agents].sort((x, y) => rank(x) - rank(y) || by.get(y.id).length - by.get(x.id).length);
  const name = new Map(r.agents.map((a) => [a.id, a]));
  const s = r.summary;
  const stat = (n, l) => `<div class="stat"><b>${n}</b><span class="muted">${l}</span></div>`;
  const urgent = r.findings.filter((f) => f.severity === 'critical' || f.severity === 'high');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<title>Agent access review</title><style>${CSS}</style></head><body><main>
<h1>Agent access review</h1>
<div class="muted">${r.sources.map((x) => `${PLAT[x.platform]} <b>${e(x.scope)}</b> (${x.repos} ${x.platform === 'gitlab' || x.platform === 'mcp-inventory' ? 'projects' : 'repositories'}, ${x.mode === 'local' ? 'local scan' : `last ${x.windowDays} days`})`).join(' · ')} · generated ${e(day(r.generatedAt))}</div>
<p class="muted">${e(r.disclaimer)}</p>
<div class="stats">${stat(s.agents, 'Agents')}${SEVERITIES.map((k) => stat(s.findings[k], k[0].toUpperCase() + k.slice(1))).join('')}${stat(s.proposals, 'Proposals')}${stat(s.gaps, 'Data gaps')}</div>
${r.drift ? `<details class="box" open><summary><b>Changes since the previous review.</b> ${r.drift.addedAgents.length} agents added, ${r.drift.removedAgents.length} removed, ${r.drift.addedFindings.length} new findings, ${r.drift.resolvedFindings.length} resolved, ${r.drift.grantChanges.length} grant changes.</summary>${list([...r.drift.addedFindings.map((f) => `New ${f.severity}: ${f.message}`), ...r.drift.resolvedFindings.map((f) => `Resolved: ${f.message}`), ...r.drift.addedAgents.map((a) => `Added agent ${a.repo || ''} ${a.name}`), ...r.drift.removedAgents.map((a) => `Removed agent ${a.repo || ''} ${a.name}`), ...r.drift.grantChanges.map((g) => `Grant ${g.grant} on ${g.agent}: ${g.from || 'none'} → ${g.to || 'none'}`)])}</details>` : ''}
${r.gaps.length ? `<details class="box gaps"${r.gaps.length <= 5 ? ' open' : ''}><summary><b>${r.gaps.length} data ${r.gaps.length === 1 ? 'source' : 'sources'} could not be fully read.</b> ${r.gaps.length === 1 ? 'Agents or access behind it' : 'Agents or access behind them'} may be missing.</summary>${list(r.gaps.map((g) => `${PLAT[g.platform]} ${g.scope} — ${g.what}: ${g.reason}`))}</details>` : ''}
${urgent.length ? `<h2>Needs attention</h2><div class="box">${table(['Severity', 'Agent', 'Finding'], urgent.map((f) => { const a = name.get(f.agentId); return [tag(f.severity, f.severity), a ? `<a href="#${e(a.id)}">${e(a.name)}</a><br><span class="muted">${e(a.repo || a.scope)}</span>` : `${e(f.repo)}<br><code>${e(f.path)}</code>`, `<b>${e(f.title)}</b><br>${e(f.message)}`]; }))}</div>` : ''}
<h2>Agents <span class="muted" id="count" style="font-weight:400;font-size:13px"></span></h2>
<div class="bar"><input id="q" type="search" placeholder="Search agents, repositories, owners, secrets" aria-label="Search"><select id="pl" aria-label="Platform"><option value="">All platforms</option><option value="github">GitHub</option><option value="gitlab">GitLab</option><option value="bitbucket">Bitbucket</option><option value="azure">Azure DevOps</option></select><select id="sv" aria-label="Severity"><option value="">Any severity</option><option value="high">High and above</option><option value="medium">Medium and above</option><option value="low">Has findings</option></select><button id="ex" type="button">Expand all</button></div>
<div class="head"><span></span><span>Agent</span><span>Where</span><span>Owner</span><span class="num">Runs</span><span class="num">Findings</span></div>
${agents.map((a) => agentCard(a, by.get(a.id))).join('') || '<p class="muted">No agents found.</p>'}
${r.mcpServers.some((m) => m.platform !== 'mcp-inventory') ? `<h2>MCP servers configured in repositories</h2><div class="box">${table(['Server', 'Where', 'Target', 'Trust', 'Credentials', ...(r.catalog ? ['Catalog'] : [])], r.mcpServers.filter((m) => m.platform !== 'mcp-inventory').map((m) => [`<b>${e(m.name)}</b>${m.disabled ? ' ' + tag('disabled') : ''}`, `${e(m.repo)}<br><code>${e(m.path)}</code>`, `<code>${e(m.target)}</code>`, [...(m.supplyChain || []).map((x) => tag(x, x === 'unpinned' || x === 'remote' ? 'bad' : '')), m.host ? `<code>${e(m.host)}</code>` : ''].filter(Boolean).join(' ') || '—', [...m.envVars.map((v) => `<code>${e(v)}</code>`), ...m.embeddedCredentials.map((v) => tag(`${v} embedded`, 'bad'))].join(' ') || '—', ...(r.catalog ? [m.approval === 'approved' ? tag('approved', 'ok') : tag('unapproved', 'bad')] : [])]))}</div>` : ''}
${r.mcpServers.some((m) => m.platform === 'mcp-inventory') ? `<h2>MCP servers installed on this machine</h2><div class="box">${table(['Server', 'Scope', 'Client', 'Target', 'Trust', 'Credentials', ...(r.catalog ? ['Catalog'] : [])], r.mcpServers.filter((m) => m.platform === 'mcp-inventory').map((m) => [`<b>${e(m.name)}</b>${m.disabled ? ' ' + tag('disabled') : ''}`, `${e(m.scope)}${m.project ? `<br><span class="muted">${e(m.project)}</span>` : ''}`, e(m.client), `<code>${e(m.target)}</code>`, [...(m.supplyChain || []).map((x) => tag(x, x === 'unpinned' || x === 'remote' ? 'bad' : '')), m.host ? `<code>${e(m.host)}</code>` : ''].filter(Boolean).join(' ') || '—', [...(m.envVars || []).map((v) => `<code>${e(v)}</code>`), ...(m.embeddedCredentials || []).map((v) => tag(`${v} embedded`, 'bad'))].join(' ') || '—', ...(r.catalog ? [m.approval === 'approved' ? tag('approved', 'ok') : tag('unapproved', 'bad')] : [])]))}</div>` : ''}
</main><script>${JS}</script></body></html>
`;
}
