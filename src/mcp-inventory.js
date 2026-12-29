import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MCP_PROJECT_FILES, MCP_USER_CONFIGS } from './catalog.js';
import { summarizeMcp } from './mcp.js';
import { arr, isObj, parseJsonc, redact } from './util.js';

const SKIP = new Set(['.git', 'node_modules', 'vendor', 'dist', 'build', '.venv', 'venv', 'target']);
const MAX_BYTES = 8 * 1024 * 1024;

const exists = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };
const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
const abs = (p) => (path.isAbsolute(p) ? path.normalize(p) : path.resolve(p));

function readDir(dir) {
  try { return fs.readdirSync(dir); } catch { return null; }
}

function currentUser() {
  try { return os.userInfo().username; } catch { return process.env.USER || process.env.USERNAME || 'unknown'; }
}

function readText(file) {
  const st = fs.statSync(file);
  if (st.size > MAX_BYTES) throw new Error('file is larger than 8 MiB');
  return redact(fs.readFileSync(file, 'utf8'));
}

function fromUri(value) {
  if (!value || typeof value !== 'string') return null;
  try { return value.startsWith('file:') ? fileURLToPath(value) : value; } catch { return null; }
}

function addRoot(out, value) {
  const dir = fromUri(value);
  if (dir && isDir(dir)) out.add(abs(dir));
}

/** Recently opened Cursor and VS Code workspaces. Missing IDE state is not an error. */
export function recentProjects(home, platform = process.platform) {
  const app = platform === 'darwin' ? path.join(home, 'Library/Application Support')
    : platform === 'win32' ? path.join(home, 'AppData/Roaming')
    : path.join(home, '.config');
  const found = new Set();
  for (const product of ['Cursor', 'Code']) {
    const user = path.join(app, product, 'User');
    const storage = path.join(user, 'globalStorage/storage.json');
    if (exists(storage)) {
      try {
        const doc = parseJsonc(fs.readFileSync(storage, 'utf8'));
        for (const f of arr(doc?.backupWorkspaces?.folders)) addRoot(found, f.folderUri || f.folder);
        for (const w of arr(doc?.backupWorkspaces?.workspaces)) addRoot(found, w.configPath || w.folder);
        for (const key of Object.keys(doc?.profileAssociations?.workspaces || {})) addRoot(found, key);
      } catch { /* unreadable IDE state is handled by the caller as a gap only when no roots remain */ }
    }
    const store = path.join(user, 'workspaceStorage');
    const names = isDir(store) ? readDir(store) : null;
    if (!names) continue;
    for (const name of names.slice(0, 200)) {
      const file = path.join(store, name, 'workspace.json');
      if (!exists(file)) continue;
      try {
        const doc = parseJsonc(fs.readFileSync(file, 'utf8'));
        addRoot(found, doc.folder || doc.workspace);
      } catch { /* skip unreadable workspace metadata */ }
    }
  }
  return [...found];
}

function looksLikeProject(dir) {
  if (exists(path.join(dir, '.git')) || isDir(path.join(dir, '.git'))) return true;
  return MCP_PROJECT_FILES.some((f) => exists(path.join(dir, f)));
}

/** A root is a project, or a parent whose children are projects. The disk is not crawled. */
export function expandRoots(roots, gaps = []) {
  const out = new Set();
  for (const root of roots) {
    let dir;
    try { dir = abs(root); } catch (e) {
      gaps.push({ scope: root, what: root, reason: e.syscall === 'uv_cwd' ? 'The current directory could not be read.' : e.message });
      continue;
    }
    if (!isDir(dir)) continue;
    if (looksLikeProject(dir)) { out.add(dir); continue; }
    const names = readDir(dir);
    if (!names) {
      gaps.push({ scope: dir, what: dir, reason: 'Directory could not be listed.' });
      continue;
    }
    for (const name of names) {
      if (SKIP.has(name)) continue;
      const child = path.join(dir, name);
      if (isDir(child) && looksLikeProject(child)) out.add(child);
    }
  }
  return [...out];
}

function record(base, summary) {
  return { ...base, ...summary };
}

function readServers(file, gaps, scope) {
  try {
    return summarizeMcp(file, readText(file));
  } catch (e) {
    gaps.push({ scope, what: file, reason: e.message });
    return [];
  }
}

function claudeProjects(file, text, gaps, meta) {
  const out = [];
  let doc;
  try { doc = parseJsonc(text); } catch (e) { gaps.push({ scope: meta.user, what: file, reason: e.message }); return out; }
  if (!isObj(doc?.projects)) return out;
  for (const [project, cfg] of Object.entries(doc.projects)) {
    if (!isObj(cfg?.mcpServers)) continue;
    const wrapped = JSON.stringify({ mcpServers: cfg.mcpServers });
    for (const s of summarizeMcp(file, wrapped)) {
      out.push(record({ ...meta, client: 'claude-code', scope: 'project', path: file, project }, s));
    }
  }
  return out;
}

function clientOf(rel) {
  if (rel.startsWith('.cursor/')) return 'cursor';
  if (rel.startsWith('.vscode/')) return 'vscode';
  if (rel.startsWith('.codex/')) return 'codex';
  if (rel.startsWith('.devin/')) return 'devin';
  return 'project';
}

/**
 * Inventory MCP servers configured for this user and for local projects.
 * Secret values are dropped by summarizeMcp. Missing files are ignored.
 */
export function inventoryMcp({ home = os.homedir(), roots, platform = process.platform, user = currentUser(), device = os.hostname(), now = new Date().toISOString() } = {}) {
  const gaps = [];
  const servers = [];
  const readUser = MCP_USER_CONFIGS.filter((c) => !c.platform || c.platform === platform);
  for (const cfg of readUser) {
    const file = cfg.abs ? cfg.path : path.join(home, cfg.path);
    if (!exists(file)) continue;
    let text;
    try { text = readText(file); } catch (e) { gaps.push({ scope: user, what: file, reason: e.message }); continue; }
    const meta = { device, user, client: cfg.client, scope: cfg.scope, path: file, project: null, collectedAt: now };
    if (cfg.client === 'claude-code' && cfg.scope === 'user') {
      try {
        const doc = parseJsonc(text);
        if (isObj(doc?.mcpServers)) {
          for (const s of summarizeMcp(file, JSON.stringify({ mcpServers: doc.mcpServers }))) servers.push(record(meta, s));
        }
      } catch (e) { gaps.push({ scope: user, what: file, reason: e.message }); }
      servers.push(...claudeProjects(file, text, gaps, { device, user, collectedAt: now }));
      continue;
    }
    for (const s of readServers(file, gaps, user)) servers.push(record(meta, s));
  }

  const discovered = [];
  for (const root of roots?.length ? roots : recentProjects(home, platform)) {
    try { discovered.push(abs(root)); }
    catch (e) { gaps.push({ scope: user, what: root, reason: e.syscall === 'uv_cwd' ? 'The current directory could not be read. Pass an absolute --root.' : e.message }); }
  }
  for (const root of discovered) {
    if (!isDir(root)) gaps.push({ scope: user, what: root, reason: 'Project root is not a directory.' });
  }
  const projects = expandRoots(discovered, gaps);
  if (!projects.length) gaps.push({ scope: user, what: 'project MCP configs', reason: 'No project roots were given or found in recent IDE workspaces.' });
  for (const project of projects) {
    for (const rel of MCP_PROJECT_FILES) {
      const file = path.join(project, rel);
      if (!exists(file)) continue;
      for (const s of readServers(file, gaps, project)) {
        servers.push(record({ device, user, client: clientOf(rel), scope: 'project', path: file, project, collectedAt: now }, s));
      }
    }
  }

  return {
    schemaVersion: 1, platform: 'mcp-inventory', scope: user, mode: 'local', collectedAt: now,
    device, user, projects, servers, gaps, repos: [],
  };
}
