import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadCatalog, matchCatalog } from '../src/mcp-catalog.js';
import { inventoryMcp, recentProjects } from '../src/mcp-inventory.js';
import { renderHtml } from '../src/report/html.js';
import { writeOutputs } from '../src/report/index.js';
import { review } from '../src/review.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const cli = (args, env) => execFileSync(process.execPath, [path.join(root, 'bin/agent-access-review.js'), ...args], { encoding: 'utf8', env });
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'aar-mcp-'));
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const SECRET = 'supersecretvalue';

function desktopPath(home, platform = process.platform) {
  if (platform === 'darwin') return path.join(home, 'Library/Application Support/Claude/claude_desktop_config.json');
  if (platform === 'win32') return path.join(home, 'AppData/Roaming/Claude/claude_desktop_config.json');
  return path.join(home, '.config/Claude/claude_desktop_config.json');
}

function vscodePath(home, platform = process.platform) {
  if (platform === 'darwin') return path.join(home, 'Library/Application Support/Code/User/mcp.json');
  if (platform === 'win32') return path.join(home, 'AppData/Roaming/Code/User/mcp.json');
  return path.join(home, '.config/Code/User/mcp.json');
}

test('inventory reads user and project MCP configs without secret values', () => {
  const home = tmp();
  const project = tmp();
  fs.mkdirSync(path.join(project, '.git'));
  write(path.join(home, '.cursor/mcp.json'), JSON.stringify({ mcpServers: { cursor: { command: 'npx', args: ['cursor-mcp'], env: { API_KEY: SECRET } } } }));
  write(desktopPath(home), JSON.stringify({ mcpServers: { desktop: { url: 'https://mcp.example.test/sse' } } }));
  write(path.join(home, '.claude.json'), JSON.stringify({
    mcpServers: { claude: { command: 'claude-mcp' } },
    projects: { [project]: { mcpServers: { localClaude: { command: 'proj-mcp', env: { TOKEN: SECRET } } } } },
    oauthAccount: { accessToken: SECRET },
  }));
  write(path.join(home, '.codex/config.toml'), '[mcp_servers.codex]\ncommand = "codex-mcp"\n');
  write(vscodePath(home), JSON.stringify({ servers: { vscode: { type: 'stdio', command: 'code-mcp' } } }));
  write(path.join(home, '.copilot/mcp-config.json'), JSON.stringify({ mcpServers: { copilot: { command: 'copilot-mcp' } } }));
  write(path.join(home, '.codeium/windsurf/mcp_config.json'), JSON.stringify({ mcpServers: { windsurf: { command: 'wind-mcp' } } }));
  write(path.join(project, '.cursor/mcp.json'), JSON.stringify({ mcpServers: { projectOnly: { command: 'local-mcp', env: { GITHUB_TOKEN: SECRET } } } }));
  write(path.join(project, '.mcp.json'), '{ not json');
  write(path.join(project, 'node_modules/pkg/.mcp.json'), JSON.stringify({ mcpServers: { hidden: { command: 'nope' } } }));

  const snap = inventoryMcp({ home, roots: [project], user: 'dev', device: 'laptop', now: '2026-12-29T00:00:00Z' });
  const names = snap.servers.map((s) => s.name).sort();
  assert.deepEqual(names, ['claude', 'codex', 'copilot', 'cursor', 'desktop', 'localClaude', 'projectOnly', 'vscode', 'windsurf'].sort());
  assert.ok(snap.servers.every((s) => s.device === 'laptop' && s.user === 'dev'));
  assert.equal(snap.servers.find((s) => s.name === 'projectOnly').scope, 'project');
  assert.equal(snap.servers.find((s) => s.name === 'localClaude').project, project);
  assert.equal(snap.servers.find((s) => s.name === 'cursor').scope, 'user');
  assert.ok(snap.gaps.some((g) => g.what.endsWith('.mcp.json')));
  assert.ok(!JSON.stringify(snap).includes(SECRET));
  assert.ok(!snap.servers.some((s) => s.name === 'hidden'));

  const r = review(snap);
  assert.ok(r.findings.some((f) => f.rule === 'embedded-credential' && /projectOnly/.test(f.message)));
  assert.ok(r.findings.some((f) => f.rule === 'local-only-mcp' && /projectOnly/.test(f.message)));
  const out = tmp();
  writeOutputs(r, out);
  const inventory = JSON.parse(fs.readFileSync(path.join(out, 'mcp-inventory.json'), 'utf8'));
  assert.equal(inventory.length, snap.servers.length);
  assert.ok(!fs.readFileSync(path.join(out, 'review.json'), 'utf8').includes(SECRET));
  assert.ok(!fs.readFileSync(path.join(out, 'report.html'), 'utf8').includes(SECRET));
  assert.match(renderHtml(r), /MCP servers installed on this machine/);
});

test('missing files are ignored and missing project roots are a gap', () => {
  const home = tmp();
  const snap = inventoryMcp({ home, user: 'dev', device: 'laptop' });
  assert.equal(snap.servers.length, 0);
  assert.ok(snap.gaps.some((g) => g.what === 'project MCP configs'));
});

test('recent IDE workspaces supply project roots', () => {
  const home = tmp();
  const project = tmp();
  fs.mkdirSync(path.join(project, '.git'));
  write(path.join(project, '.vscode/mcp.json'), JSON.stringify({ servers: { ide: { command: 'ide-mcp' } } }));
  const storage = process.platform === 'darwin'
    ? path.join(home, 'Library/Application Support/Cursor/User/globalStorage/storage.json')
    : process.platform === 'win32'
      ? path.join(home, 'AppData/Roaming/Cursor/User/globalStorage/storage.json')
      : path.join(home, '.config/Cursor/User/globalStorage/storage.json');
  write(storage, JSON.stringify({ backupWorkspaces: { folders: [{ folderUri: pathToFileUrl(project) }] } }));
  assert.deepEqual(recentProjects(home), [path.resolve(project)]);
  const snap = inventoryMcp({ home, user: 'dev', device: 'laptop' });
  assert.equal(snap.servers[0].name, 'ide');
  assert.equal(snap.projects[0], path.resolve(project));
});

test('an unreadable project root is a gap and does not stop the inventory', () => {
  const blocked = tmp();
  fs.chmodSync(blocked, 0);
  try {
    const snap = inventoryMcp({ home: tmp(), roots: [blocked], user: 'dev', device: 'laptop' });
    assert.equal(snap.servers.length, 0);
    assert.ok(snap.gaps.some((g) => g.what === 'project MCP configs' || /could not be listed|not a directory/.test(g.reason)));
  } finally {
    fs.chmodSync(blocked, 0o755);
  }
});

test('a parent root searches child projects and skips node_modules', () => {
  const parent = tmp();
  const child = path.join(parent, 'app');
  fs.mkdirSync(path.join(child, '.git'), { recursive: true });
  write(path.join(child, '.mcp.json'), JSON.stringify({ mcpServers: { child: { command: 'child-mcp' } } }));
  write(path.join(parent, 'node_modules/pkg/.mcp.json'), JSON.stringify({ mcpServers: { hidden: { command: 'nope' } } }));
  const snap = inventoryMcp({ home: tmp(), roots: [parent], user: 'dev', device: 'laptop' });
  assert.deepEqual(snap.servers.map((s) => s.name), ['child']);
});

test('catalog check flags servers whose name or target is not approved', () => {
  const file = path.join(tmp(), 'mcp-allowlist.yml');
  write(file, 'servers:\n  - name: cursor\n    owner: platform\n    target: npx cursor-mcp\n  - name: local\n    owner: app\n');
  const catalog = loadCatalog(file);
  assert.equal(matchCatalog({ name: 'cursor', target: 'npx cursor-mcp' }, catalog).approved, true);
  assert.equal(matchCatalog({ name: 'cursor', target: 'npx other' }, catalog).approved, false);
  assert.equal(matchCatalog({ name: 'local', target: 'anything' }, catalog).approved, true);
  const snap = {
    platform: 'mcp-inventory', scope: 'dev', mode: 'local', collectedAt: '2026-12-29T00:00:00Z', projects: ['/app'], gaps: [], repos: [],
    servers: [
      { name: 'cursor', target: 'npx cursor-mcp', path: '/home/dev/.cursor/mcp.json', scope: 'user', project: null, envVars: [], embeddedCredentials: [] },
      { name: 'shadow', target: 'npx shadow-mcp', path: '/app/.mcp.json', scope: 'project', project: '/app', envVars: [], embeddedCredentials: [] },
    ],
  };
  const plain = review(snap);
  assert.equal(plain.findings.filter((f) => f.rule === 'unapproved-mcp').length, 0);
  const checked = review(snap, { catalog });
  assert.equal(checked.mcpServers.find((s) => s.name === 'cursor').approval, 'approved');
  assert.equal(checked.findings.filter((f) => f.rule === 'unapproved-mcp').length, 1);
  assert.match(checked.findings.find((f) => f.rule === 'unapproved-mcp').message, /shadow/);
  assert.match(renderHtml(checked), /unapproved/);
});

test('inventory-mcp CLI writes a redacted report', () => {
  const home = tmp();
  const project = tmp();
  fs.mkdirSync(path.join(project, '.git'));
  write(path.join(home, '.cursor/mcp.json'), JSON.stringify({ mcpServers: { cursor: { command: 'npx', env: { API_KEY: SECRET } } } }));
  write(path.join(project, '.cursor/mcp.json'), JSON.stringify({ mcpServers: { local: { command: 'local-mcp' } } }));
  const out = tmp();
  cli(['inventory-mcp', '--root', project, '--out', out, '--quiet'], { ...process.env, HOME: home });
  const inventory = JSON.parse(fs.readFileSync(path.join(out, 'mcp-inventory.json'), 'utf8'));
  assert.ok(inventory.some((s) => s.name === 'cursor' && s.scope === 'user'));
  assert.ok(inventory.some((s) => s.name === 'local' && s.scope === 'project'));
  assert.ok(!JSON.stringify(inventory).includes(SECRET));
  assert.match(fs.readFileSync(path.join(out, 'report.html'), 'utf8'), /MCP servers installed on this machine/);
  const catalog = path.join(tmp(), 'allow.yml');
  write(catalog, 'servers:\n  - name: cursor\n    target: npx\n');
  const checked = tmp();
  cli(['inventory-mcp', '--root', project, '--catalog', catalog, '--out', checked, '--quiet'], { ...process.env, HOME: home });
  const reviewOut = JSON.parse(fs.readFileSync(path.join(checked, 'review.json'), 'utf8'));
  assert.equal(reviewOut.mcpServers.find((s) => s.name === 'cursor').approval, 'approved');
  assert.ok(reviewOut.findings.some((f) => f.rule === 'unapproved-mcp' && /local/.test(f.message)));
  const shown = cli(['inventory-mcp', '--root', project, '--catalog', catalog, '--out', tmp()], { ...process.env, HOME: home });
  assert.match(shown, /NAME\s+SCOPE\s+CLIENT\s+TARGET/);
  assert.match(shown, /cursor/);
  assert.match(shown, /unapproved/);
  assert.match(shown, /unapproved-mcp/);
  const listed = cli(['catalog', 'show', catalog]);
  assert.match(listed, /cursor/);
  const checkedCli = cli(['catalog', 'check', catalog, '--root', project, '--out', tmp()], { ...process.env, HOME: home });
  assert.match(checkedCli, /approved/);
  assert.match(checkedCli, /unapproved/);
  const json = JSON.parse(cli(['inventory-mcp', '--root', project, '--json', '--out', tmp()], { ...process.env, HOME: home }));
  assert.ok(json.mcpServers.some((s) => s.name === 'cursor'));
  assert.match(cli(['inventory-mcp', '--help']), /inventory-mcp/);
  assert.match(cli(['catalog', '--help']), /catalog check/);
});

function pathToFileUrl(dir) {
  const resolved = path.resolve(dir);
  return process.platform === 'win32' ? `file:///${resolved.replace(/\\/g, '/')}` : `file://${resolved}`;
}
