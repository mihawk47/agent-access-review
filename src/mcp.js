import { MCP_FILES } from './catalog.js';
import { arr, isObj, looksSecret, parseJsonc, REDACTED, redact, str, uniq } from './util.js';

export const isMcpFile = (path) => MCP_FILES.some((f) => path === f || (f !== 'mcp.json' && path.endsWith('/' + f))) && !/(^|\/)(node_modules|vendor|fixtures?|testdata|__fixtures__)\//.test(path);

function parseToml(text) {
  const servers = {};
  let cur = null;
  let sub = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    const h = /^\[mcp_servers\.(?:"([^"]+)"|([\w-]+))(?:\.([\w-]+))?\]/.exec(line);
    if (h) { cur = servers[h[1] || h[2]] ??= {}; sub = h[3]; if (sub) cur[sub] ??= {}; continue; }
    if (line.startsWith('[')) { cur = null; continue; }
    const kv = cur && /^([\w-]+)\s*=\s*(.+)$/.exec(line);
    if (!kv) continue;
    let v = kv[2].trim();
    try { v = JSON.parse(v); } catch { v = v.replace(/^'|'$/g, ''); }
    (sub ? cur[sub] : cur)[kv[1]] = v;
  }
  return servers;
}

function serversOf(path, text) {
  if (path.endsWith('.toml')) return parseToml(text);
  const doc = parseJsonc(text);
  if (!isObj(doc)) return {};
  return doc.mcpServers || doc.servers || (isObj(doc.mcp) ? doc.mcp.servers || doc.mcp : null) || {};
}

const refs = (s) => [...str(s).matchAll(/\$\{(?:env:)?([A-Za-z_]\w*)(?::-[^}]*)?\}|\{env:([A-Za-z_]\w*)\}|\$([A-Z_][A-Z0-9_]+)/g)].map((m) => m[1] || m[2] || m[3]);
const isLiteral = (v) => typeof v === 'string' && v.length >= 8 && !refs(v).length && !/^(<|your|xxx|changeme|todo|example|placeholder)/i.test(v);

const PINNED = (v) => Boolean(v) && !/^(latest|\*|x)$/i.test(v) && !/[~^<>*]/.test(v);

/** Classify an MCP target for supply-chain review. Secret values are never kept. */
export function classifyMcpTarget({ command = [], url = '' } = {}) {
  const cmd = command.map(str);
  const joined = cmd.join(' ');
  const rawUrl = str(url);
  const out = { package: null, version: null, pinned: null, host: null, supplyChain: [] };
  if (rawUrl) {
    try {
      const u = new URL(rawUrl);
      if (u.protocol === 'http:' || u.protocol === 'https:') {
        out.host = u.host;
        if (u.hostname !== 'localhost' && u.hostname !== '127.0.0.1' && u.hostname !== '::1') out.supplyChain.push('remote');
      }
    } catch { /* keep host empty */ }
  }
  const npx = /\b(?:npx|pnpm\s+dlx|bunx|yarn\s+dlx)\b/.test(joined)
    && /(?:npx|pnpm\s+dlx|bunx|yarn\s+dlx)(?:\s+-[^\s]+)*\s+(@?[\w.-]+(?:\/[\w.-]+)?)(?:@([^\s]+))?/.exec(joined);
  const uvx = /\b(?:uvx|uv\s+tool\s+run)\b/.test(joined)
    && /(?:uvx|uv\s+tool\s+run)(?:\s+-[^\s]+)*\s+([\w.-]+)(?:==([^\s]+))?/.exec(joined);
  const hit = npx || uvx;
  if (hit) {
    out.package = hit[1];
    out.version = hit[2] || null;
    out.pinned = PINNED(out.version);
    if (!out.pinned) out.supplyChain.push('unpinned');
  }
  return out;
}

/** Reduce an MCP config to non-sensitive facts. Literal credential values are never kept. */
export function summarizeMcp(path, text) {
  const servers = serversOf(path, text);
  if (!isObj(servers)) return [];
  return Object.entries(servers).filter(([, s]) => isObj(s)).map(([name, s]) => {
    const envVars = new Set(refs(JSON.stringify(s)));
    if (s.bearer_token_env_var) envVars.add(s.bearer_token_env_var);
    for (const v of arr(s.env_vars)) envVars.add(str(v));
    const embedded = [];
    for (const bag of [s.env, s.environment, s.headers, s.http_headers]) {
      if (!isObj(bag)) continue;
      for (const [k, v] of Object.entries(bag)) {
        if (str(v).includes(REDACTED) || (looksSecret(k) && isLiteral(str(v).replace(/^Bearer\s+/i, '')))) embedded.push(k);
      }
    }
    const cmd = [...arr(s.command), ...arr(s.args)].map(str);
    const rawUrl = str(s.url || s.serverUrl || s.httpUrl);
    const risk = classifyMcpTarget({ command: cmd, url: rawUrl });
    let target = cmd.join(' ');
    if (rawUrl) {
      try {
        const u = new URL(rawUrl);
        target = u.origin + u.pathname;
        for (const [k, v] of u.searchParams) if (looksSecret(k) && isLiteral(v)) embedded.push(`query:${k}`);
      } catch { target = rawUrl.split('?')[0]; }
    }
    cmd.forEach((a, i) => {
      const m = /^--?([\w-]*(?:token|key|secret|password)[\w-]*)(?:=(.+))?$/i.exec(a);
      const v = m && (m[2] ?? cmd[i + 1]);
      if (v && (isLiteral(v) || v.includes(REDACTED))) { embedded.push(m[1]); target = target.replace(v, REDACTED); }
      else if (a.includes(REDACTED)) embedded.push('argument');
    });
    return {
      name, transport: rawUrl ? 'remote' : 'local', target: redact(target).slice(0, 200),
      envVars: uniq([...envVars]), embeddedCredentials: uniq(embedded),
      disabled: s.disabled === true || s.enabled === false,
      package: risk.package, version: risk.version, pinned: risk.pinned, host: risk.host, supplyChain: risk.supplyChain,
    };
  });
}
