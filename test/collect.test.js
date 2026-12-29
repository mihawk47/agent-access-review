import assert from 'node:assert/strict';
import test from 'node:test';
import { collectGithub } from '../src/github/collect.js';
import { collectGitlab } from '../src/gitlab/collect.js';
import { createClient } from '../src/http.js';
import { review } from '../src/review.js';

const now = '2026-12-01T00:00:00Z';
function fake(routes, calls = []) {
  return async (url, init) => {
    const u = new URL(url);
    calls.push({ method: init.method, path: u.pathname, body: init.body });
    let r = routes[decodeURIComponent(u.pathname)];
    if (typeof r === 'function') r = r(u, init.body && JSON.parse(init.body));
    if (r === undefined) return new Response('{"message":"Not Found"}', { status: 404 });
    if (r instanceof Response) return r;
    return new Response(typeof r === 'string' ? r : JSON.stringify(r));
  };
}

test('client refuses writes and foreign origins', async () => {
  const c = createClient({ baseUrl: 'https://a.test', fetchImpl: fake({}) });
  await assert.rejects(c.graphql('https://a.test/gql', 'mutation { x }'), /non-read/);
  await assert.rejects(c.get('https://evil.test/'), /credentials/);
});

test('pagination follows links and reports truncation', async () => {
  const c = createClient({ baseUrl: 'https://a.test', fetchImpl: fake({ '/l': (u) => (u.searchParams.get('page') ? [3] : new Response('[1,2]', { headers: { link: '<https://a.test/l?page=2>; rel="next"' } })) }) });
  assert.deepEqual(await c.list('/l'), { items: [1, 2, 3], truncated: false });
  assert.deepEqual(await c.list('/l', { max: 2 }), { items: [1, 2], truncated: true });
});

test('github collector', async () => {
  const R = '/repos/o/r';
  const calls = [];
  const routes = {
    '/orgs/o/repos': [{ full_name: 'o/r', default_branch: 'main', private: false, html_url: 'https://github.com/o/r' }, { full_name: 'o/old', archived: true }],
    '/orgs/o/actions/permissions/workflow': { default_workflow_permissions: 'read' },
    '/orgs/o/installations': new Response('{"message":"Forbidden"}', { status: 403 }),
    '/orgs/o/copilot/coding-agent/permissions': { enabled_repositories: 'selected' },
    '/orgs/o/copilot/coding-agent/permissions/repositories': { repositories: [{ full_name: 'o/r' }] },
    '/orgs/o/actions/secrets': { secrets: [] },
    [`${R}/git/trees/main`]: { tree: ['.github/workflows/a.yml', '.mcp.json'].map((path) => ({ path, type: 'blob' })) },
    [`${R}/contents/.github/workflows/a.yml`]: 'on: push\njobs:\n  ai:\n    permissions: { contents: write }\n    steps:\n      - name: go\n        uses: openai/codex-action@v1\n',
    [`${R}/contents/.mcp.json`]: '{"mcpServers":{"x":{"command":"x","env":{"API_KEY":"supersecretvalue"}}}}',
    [`${R}/actions/workflows`]: { workflows: [{ id: 1, path: '.github/workflows/a.yml' }] },
    [`${R}/commits`]: [{ author: { login: 'amy', type: 'User' } }],
    [`${R}/actions/secrets`]: { secrets: [] },
    [`${R}/actions/organization-secrets`]: { secrets: [] },
    [`${R}/environments`]: { environments: [] },
    [`${R}/actions/workflows/1/runs`]: { workflow_runs: [{ id: 5, created_at: '2026-11-20T00:00:00Z', event: 'push', conclusion: 'success' }, { id: 6, conclusion: 'skipped' }] },
    [`${R}/actions/runs/5/jobs`]: { jobs: [{ name: 'ai', conclusion: 'success', steps: [{ name: 'Set up job', conclusion: 'success' }, { name: 'go', conclusion: 'success' }] }] },
    [`${R}/agents/secrets`]: { secrets: [{ name: 'K' }] },
    [`${R}/agents/organization-secrets`]: { secrets: [] },
    [`${R}/issues`]: [], [`${R}/issues/comments`]: [], [`${R}/pulls/comments`]: [],
  };
  const s = await collectGithub({ org: 'o', token: 't', now, fetchImpl: fake(routes, calls) });
  assert.ok(calls.every((c) => c.method === 'GET'));
  assert.ok(!JSON.stringify(s).includes('supersecretvalue'));
  assert.deepEqual(s.gaps.map((g) => g.what), ['installed GitHub Apps']);
  const r = review(s);
  assert.deepEqual(r.agents.map((a) => a.kind), ['workflow', 'copilot']);
  assert.deepEqual(r.agents[0].owner.owners, ['@amy']);
  assert.equal(r.agents[0].usage.runs, 1);
});

test('gitlab collector drops variable values', async () => {
  const B = '/api/v4/projects/7';
  const proj = { id: 7, path_with_namespace: 'g/p', namespace: { kind: 'group' }, default_branch: 'main', visibility: 'private', ci_push_repository_for_job_token_allowed: false };
  const routes = {
    '/api/v4/groups/g/projects': [proj],
    '/api/v4/groups/g/variables': [{ key: 'G_TOKEN', value: 'LEAK1', masked: true }],
    [B]: proj,
    [`${B}/repository/tree`]: [{ path: '.gitlab-ci.yml', type: 'blob' }],
    [`${B}/repository/files/.gitlab-ci.yml/raw`]: 'include:\n  - project: x/y\n    file: a.yml\n',
    [`${B}/ci/lint`]: { merged_yaml: '---\nai:\n  script:\n  - claude -p hi\n' },
    [`${B}/variables`]: [{ key: 'ANTHROPIC_API_KEY', value: 'LEAK2', masked: true, protected: false }],
    [`${B}/repository/commits`]: [{ author_name: 'Amy' }],
    [`${B}/protected_branches`]: [{ name: 'main' }],
    [`${B}/protected_tags`]: [],
    [`${B}/access_tokens`]: [],
    [`${B}/jobs`]: [
      { id: 3, name: 'ai', created_at: '2026-11-20T00:00:00Z', started_at: '2026-11-20T00:00:00Z', ref: 'main', pipeline: { id: 9 } },
      { id: 2, name: 'other', created_at: '2026-11-20T00:00:00Z', started_at: '2026-11-20T00:00:00Z', ref: 'main', pipeline: { id: 9 } },
      { id: 1, name: 'ai', created_at: '2025-01-01T00:00:00Z', started_at: '2025-01-01T00:00:00Z', ref: 'main', pipeline: { id: 1 } },
    ],
    [`${B}/pipelines`]: [{ id: 9, source: 'push' }],
    [`${B}/members/all/42`]: { access_level: 30 },
    '/api/graphql': (u, { query }) => {
      const consumer = { id: 'c1', enabled: true, serviceAccount: { id: 'gid://gitlab/User/42', username: 'ai-x-g' }, item: { name: 'X', itemType: 'FLOW' } };
      if (query.includes('sessions')) return { data: { project: { aiFlowTriggers: { nodes: [{ sessions: { nodes: [{ id: 's1', createdAt: '2026-11-25T00:00:00Z' }] } }] } } } };
      if (query.includes('aiCatalogConfiguredItems')) return { data: { aiCatalogConfiguredItems: { nodes: [consumer] } } };
      return { data: { project: { aiFlowTriggers: { nodes: [{ id: 't1', eventTypes: [0], active: true, user: consumer.serviceAccount, lastRun: { startedAt: '2026-11-25T00:00:00Z' }, aiCatalogItemConsumer: consumer }] } } } };
    },
  };
  const s = await collectGitlab({ group: 'g', token: 't', now, fetchImpl: fake(routes) });
  assert.ok(!JSON.stringify(s).includes('LEAK'));
  assert.deepEqual(s.gaps, []);
  assert.equal(s.repos[0].history.runs.length, 1);
  const r = review(s);
  assert.deepEqual(r.agents.map((a) => [a.kind, a.usage.runs]), [['ci-job', 1], ['duo-flow', 1]]);
  assert.equal(r.agents[1].grants[0].level, 'Developer');

  // Instance-wide scan by an administrator.
  const inst = { ...routes, '/api/v4/user': { username: 'root', is_admin: true }, '/api/v4/projects': [proj], '/api/v4/admin/ci/variables': [{ key: 'INSTANCE_DEPLOY_KEY', value: 'LEAK3', masked: true }] };
  const s2 = await collectGitlab({ all: true, token: 't', url: 'https://gitlab.test', now, fetchImpl: fake(inst) });
  assert.equal(s2.scope, 'gitlab.test');
  assert.ok(!JSON.stringify(s2).includes('LEAK'));
  const g = review(s2).agents[0].grants.find((x) => x.name === 'INSTANCE_DEPLOY_KEY');
  assert.equal(g.scope, 'instance');
  await assert.rejects(collectGitlab({ all: true, token: 't', now, fetchImpl: fake({ ...inst, '/api/v4/user': { username: 'amy', is_admin: false } }) }), /administrator/);
});
