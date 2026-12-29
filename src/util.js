import { createHash } from 'node:crypto';
import YAML from 'yaml';

export const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
export const arr = (v) => (v == null ? [] : Array.isArray(v) ? v : [v]);
export const str = (v) => (v == null ? '' : typeof v === 'string' ? v : typeof v === 'object' ? JSON.stringify(v) : String(v));
export const uniq = (xs) => [...new Set(xs)];
export const truthy = (v) => v === true || /^(true|1|yes)$/i.test(str(v).trim());

/** Parse YAML leniently. GitLab files may start with a `spec:` header document and use `!reference`. */
export function parseYaml(text) {
  const docs = YAML.parseAllDocuments(String(text ?? ''), { logLevel: 'silent', uniqueKeys: false, merge: true });
  const values = [];
  for (const doc of docs) {
    if (doc.errors?.length) throw new Error(doc.errors[0].message.split('\n')[0]);
    const v = doc.toJS({ maxAliasCount: 1000 });
    if (v != null) values.push(v);
  }
  if (values.length > 1 && isObj(values[0]) && values[0].spec && Object.keys(values[0]).length === 1) return values[1];
  return values[0] ?? null;
}

export const toYaml = (v) => YAML.stringify(v, { lineWidth: 0, aliasDuplicateObjects: false });

/** JSON with comments and trailing commas, as used by many MCP config files. */
export function parseJsonc(text) {
  let out = '';
  let inStr = false;
  const s = String(text);
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inStr) {
      out += c;
      if (c === '\\') out += s[++i] ?? '';
      else if (c === '"') inStr = false;
    } else if (c === '"') { inStr = true; out += c; }
    else if (c === '/' && s[i + 1] === '/') { while (i < s.length && s[i] !== '\n') i++; out += '\n'; }
    else if (c === '/' && s[i + 1] === '*') { const e = s.indexOf('*/', i + 2); i = e < 0 ? s.length : e + 1; }
    else if ((c === '}' || c === ']')) out = out.replace(/,(\s*)$/, '$1') + c;
    else out += c;
  }
  return JSON.parse(out);
}

export function lineOf(text, needle) {
  if (!text || !needle) return 1;
  const i = String(text).indexOf(needle);
  return i < 0 ? 1 : String(text).slice(0, i).split('\n').length;
}

export const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 80);
export const hash = (s) => createHash('sha256').update(String(s)).digest('hex').slice(0, 12);

export function globToRegex(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*' && glob[i + 1] === '*') {
      if (glob[i + 2] === '/') { re += '(?:.*/)?'; i += 2; } else { re += '.*'; i++; }
    } else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

/** Wildcard match where `*` spans slashes (GitLab protected refs and environment scopes). */
export const wildMatch = (pattern, value) =>
  new RegExp(`^${String(pattern).split('*').map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`).test(String(value));

export async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i], i); }
  }));
  return out;
}

export const daysAgo = (now, days) => new Date(new Date(now).getTime() - days * 864e5).toISOString();

// ---------- credential handling ----------

const TOKEN_PATTERNS = [
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bglpat-[A-Za-z0-9_.-]{16,}/g,
  /\bgl(?:dt|rt|ptt|soat|cbt|ft|imt|agent|oas)-[A-Za-z0-9_.-]{16,}/g,
  /\bsk-[A-Za-z0-9_-]{20,}\b/g,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
  /\bxox[abposr]-[A-Za-z0-9-]{10,}/g,
  /\bAIza[0-9A-Za-z_-]{30,}/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
];
export const REDACTED = '[REDACTED]';

export function redact(text) {
  if (typeof text !== 'string') return text;
  let t = text;
  for (const p of TOKEN_PATTERNS) t = t.replace(p, (m) => REDACTED + '\n'.repeat((m.match(/\n/g) || []).length));
  // userinfo in URLs, unless it is a variable reference
  t = t.replace(/(\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@'"]+:)([^\s@/'"]+)(@)/gi, (m, a, pw, b) => (/\$/.test(pw) ? m : a + REDACTED + b));
  return t;
}

export const looksSecret = (name) =>
  /(TOKEN|SECRET|PASSWORD|PASSWD|PASSPHRASE|API_?KEY|ACCESS_KEY|PRIVATE_KEY|CREDENTIALS?|_PAT$|^PAT$|_PAT_|AUTH|DSN|DATABASE_URL|CONNECTION_STRING|WEBHOOK|_KEY$|KUBECONFIG|SERVICE_ACCOUNT|CERT)/i.test(name);

/** A credential for the model provider itself. Every agent has one, so it is tracked apart from other secrets. */
export const isModelKey = (name) =>
  /^(?:.*_)?(ANTHROPIC|OPENAI|CLAUDE|CODEX|GEMINI|CURSOR|FACTORY|DROID|AMP|WARP|OPENROUTER|MISTRAL|XAI|GROQ|DEEPSEEK|QWEN|DASHSCOPE|GOOSE|OPENHANDS|LLM|AI|MODEL)(?:_[A-Z0-9]+)*_(API_KEY|OAUTH_TOKEN|ACCESS_TOKEN|KEY|TOKEN)$/i.test(name)
  && !/GITLAB|GITHUB|GH_|SLACK/i.test(name);

export const isForgeToken = (name) =>
  /(^|_)(GH|GITHUB|GITLAB|GLAB|GL|REPO|PROJECT|GROUP|CI_PUSH|PUSH|BOT|PAT|PERSONAL_ACCESS|ACCESS)(_[A-Z0-9]+)*_(TOKEN|PAT)$|(^|_)PAT$|_PAT_|^(PAT|GH_PAT|PERSONAL_ACCESS_TOKEN)$/i.test(name)
  && !isModelKey(name) && !/SLACK|NPM|DOCKER|AWS|VAULT|JIRA|LINEAR|SENTRY|PYPI|CARGO|DISCORD|NOTION/i.test(name);
