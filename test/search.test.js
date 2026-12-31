import assert from 'node:assert/strict';
import test from 'node:test';
import { collectGithub } from '../src/github/collect.js';
import { findQueries, orQueries, qualifySearch } from '../src/github/search.js';

function fake(routes) {
  return async (url) => {
    const u = new URL(url);
    let r = routes[decodeURIComponent(u.pathname)];
    if (typeof r === 'function') r = r(u);
    if (r === undefined) return new Response('{"message":"Not Found"}', { status: 404 });
    if (r instanceof Response) return r;
    return new Response(typeof r === 'string' ? r : JSON.stringify(r));
  };
}

test('findQueries scopes agents and mcp files to an org', () => {
  const q = findQueries({ org: 'acme', find: ['agents', 'mcp'] });
  assert.ok(q.length >= 2);
  assert.match(q[0], /org:acme/);
  assert.match(q[0], /path:\.github\/workflows/);
  assert.match(q.join('\n'), /claude-code-action|codex-action/);
  assert.match(q.join('\n'), /filename:mcp.json/);
  for (const s of q) {
    assert.doesNotMatch(s, /[()]/);
    assert.doesNotMatch(s, /\bis:public\b/);
    assert.ok((s.match(/\bOR\b/g) || []).length <= 3);
  }
  assert.equal(qualifySearch('claude-code-action', { org: 'acme' }), 'org:acme claude-code-action');
  assert.equal(qualifySearch('org:acme claude', { org: 'acme' }), 'org:acme claude');
  assert.equal(qualifySearch('claude-code-action', { user: 'mihawk47' }), 'user:mihawk47 claude-code-action');
  const open = findQueries({ find: ['agents'] });
  assert.doesNotMatch(open[0], /\borg:/);
  assert.match(open[0], /^path:\.github\/workflows /);
});

test('orQueries stays within GitHub REST operator limits', () => {
  const q = orQueries(['a', 'b', 'c', 'd', 'e'], { prefix: 'path:.github/workflows' });
  assert.equal(q.length, 2);
  assert.equal(q[0], 'path:.github/workflows a OR b OR c OR d');
  assert.equal(q[1], 'path:.github/workflows e');
  assert.equal(orQueries(['mcp.json', 'opencode.json'], { field: 'filename' })[0], 'filename:mcp.json OR filename:opencode.json');
});

test('github collector lists a personal account without an org', async () => {
  const routes = {
    '/users/alice/repos': [{ full_name: 'alice/app', default_branch: 'main', private: false, html_url: 'https://github.com/alice/app' }],
    '/repos/alice/app/git/trees/main': { tree: [] },
  };
  const s = await collectGithub({ user: 'alice', publicOnly: true, token: 't', now: '2026-12-01T00:00:00Z', fetchImpl: fake(routes) });
  assert.equal(s.scope, 'alice');
  assert.equal(s.repos[0].name, 'alice/app');
});

test('github collector discovers repos from code search and can skip history', async () => {
  const R = '/repos/o/r';
  const calls = [];
  const routes = {
    '/search/code': { items: [{ repository: { full_name: 'o/r' }, path: '.github/workflows/a.yml' }], total_count: 1 },
    '/repos/o/r': { full_name: 'o/r', default_branch: 'main', private: false, html_url: 'https://github.com/o/r' },
    [`${R}/git/trees/main`]: { tree: ['.github/workflows/a.yml', '.mcp.json'].map((path) => ({ path, type: 'blob' })) },
    [`${R}/contents/.github/workflows/a.yml`]: 'on: issues\njobs:\n  ai:\n    permissions: { contents: write }\n    steps:\n      - uses: openai/codex-action@v1\n',
    [`${R}/contents/.mcp.json`]: '{"mcpServers":{"x":{"command":"npx","args":["-y","@foo/server"]}}}',
    [`${R}/actions/workflows`]: { workflows: [{ id: 1, path: '.github/workflows/a.yml' }] },
    [`${R}/commits`]: [{ author: { login: 'amy', type: 'User' } }],
    [`${R}/actions/permissions/workflow`]: { default_workflow_permissions: 'read' },
    [`${R}/actions/secrets`]: { secrets: [] },
    [`${R}/actions/organization-secrets`]: { secrets: [] },
    [`${R}/environments`]: { environments: [] },
  };
  const fetchImpl = async (url, init) => {
    calls.push(new URL(url).pathname);
    return fake(routes)(url, init);
  };
  const s = await collectGithub({ org: 'o', find: ['agents'], token: 't', now: '2026-12-01T00:00:00Z', history: false, fetchImpl });
  assert.ok(calls.includes('/search/code'));
  assert.ok(!calls.some((p) => p.includes('/actions/workflows/1/runs')));
  assert.equal(s.repos[0].history['.github/workflows/a.yml'].status, 'unavailable');
  assert.equal(s.repos[0].mcp['.mcp.json'][0].package, '@foo/server');
});

test('github collector falls back to listing when code search is rejected', async () => {
  const routes = {
    '/search/code': new Response(JSON.stringify({ message: 'ERROR_TYPE_QUERY_PARSING_FATAL unable to parse query!' }), { status: 422, headers: { 'content-type': 'application/json' } }),
    '/orgs/makenotion/repos': [{ full_name: 'makenotion/public', default_branch: 'main', private: false, html_url: 'https://github.com/makenotion/public' }],
    '/repos/makenotion/public/git/trees/main': { tree: [] },
  };
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push(new URL(url).pathname);
    return fake(routes)(url, init);
  };
  const s = await collectGithub({ org: 'makenotion', find: ['agents'], publicOnly: true, token: 't', now: '2026-12-01T00:00:00Z', history: false, fetchImpl });
  assert.ok(calls.includes('/search/code'));
  assert.ok(calls.includes('/orgs/makenotion/repos'));
  assert.ok(!calls.some((p) => p.includes('/actions/permissions/workflow') || p.includes('/installations') || p.includes('/copilot/') || p.includes('/actions/secrets')));
  assert.equal(s.repos[0].name, 'makenotion/public');
  assert.ok(s.gaps.some((g) => /listing organization repositories/.test(g.reason)));
  assert.ok(s.gaps.some((g) => g.what === 'organization settings'));
});
