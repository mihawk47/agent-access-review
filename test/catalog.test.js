import assert from 'node:assert/strict';
import test from 'node:test';
import { AGENT_CLIS, findAction, findClis, findImage, GITHUB_ACTIONS, GITHUB_APPS, GITLAB_TEMPLATES, MCP_PROJECT_FILES, MCP_USER_CONFIGS, unsafeInputs } from '../src/catalog.js';

test('catalog entries are complete', () => {
  for (const [name, a] of Object.entries(GITHUB_ACTIONS)) {
    assert.ok(a.vendor, name);
    assert.ok(Array.isArray(a.prompts) && Array.isArray(a.config), name);
  }
  for (const c of AGENT_CLIS) {
    assert.ok(c.vendor && c.cmd && c.mode instanceof RegExp, c.vendor);
  }
  for (const slug of Object.keys(GITHUB_APPS)) assert.match(slug, /^[a-z0-9-]+$/);
  for (const t of GITLAB_TEMPLATES) {
    assert.ok(t.project && t.files.length && t.jobs.length);
  }
  for (const c of MCP_USER_CONFIGS) assert.ok(c.client && c.scope && c.path, c.path);
  assert.ok(MCP_PROJECT_FILES.includes('.cursor/mcp.json') && MCP_PROJECT_FILES.includes('.devin/mcp_config.local.json'));
});

test('known agents are recognized and ordinary tools are not', () => {
  assert.equal(findAction('anthropics/claude-code-action@v1').vendor, 'Claude Code');
  assert.equal(findAction('actions/checkout@v4'), null);
  assert.equal(findClis('codex exec "fix the test"')[0].vendor, 'Codex');
  assert.equal(findClis('npm test').length, 0);
  assert.equal(findImage('ghcr.io/anthropics/claude-code:latest'), 'Claude Code');
  assert.equal(findImage('node:22'), null);
  assert.ok(unsafeInputs({ claude_args: '--dangerously-skip-permissions' }).length);
});
