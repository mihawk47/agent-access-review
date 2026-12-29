import assert from 'node:assert/strict';
import test from 'node:test';
import { collectAzure } from '../src/azure/collect.js';
import { review } from '../src/review.js';

const YML = `
pr: ['*']
variables:
  - group: prod
steps:
  - script: claude -p "Review $(System.PullRequest.Title)" --dangerously-skip-permissions
  - task: AzureCLI@2
    inputs:
      azureSubscription: prod-sub
`;

const snap = () => ({
  platform: 'azure', scope: 'acme/payments', windowDays: 90, org: {}, gaps: [],
  repos: [{
    name: 'acme/payments/api', project: 'acme/payments', visibility: 'public', defaultBranch: 'main',
    files: { 'azure-pipelines.yml': YML },
    variableGroups: [{ name: 'prod', shared: true, variables: [{ name: 'ANTHROPIC_API_KEY', secret: true }, { name: 'DB_PASSWORD', secret: true }] }],
    serviceConnections: [{ name: 'prod-sub', type: 'azurerm' }],
    policies: { creatorVoteCounts: true, blockLastPusher: false, resetOnPush: false },
    history: { 'azure-pipelines.yml': { status: 'complete', runs: [{ id: 9, at: '2026-11-03T00:00:00Z', event: 'pull-request' }] } },
  }],
});

test('azure pipeline reports injected secrets, service connections, and weak approvals', () => {
  const r = review(snap());
  assert.equal(r.agents.length, 1);
  const a = r.agents[0];
  assert.equal(a.grants.find((g) => g.name === 'DB_PASSWORD').referenced, false);
  assert.equal(a.grants.find((g) => g.name === 'prod-sub').scope, 'service-connection');
  assert.ok(a.notes.some((n) => /creator/.test(n)));
  assert.ok(a.weakenedSafeguards.length);
  assert.equal(a.triggers.find((t) => t.event === 'pull-request').exposure, 'outsider-input');
});

test('azure collector keeps secret names and drops values', async () => {
  const routes = {
    '/acme/_apis/projects': { value: [{ name: 'payments' }] },
    '/acme/payments/_apis/git/repositories': { value: [{ id: 'r1', name: 'api', defaultBranch: 'refs/heads/main', webUrl: 'https://dev.azure.com/acme/payments/_git/api', project: { visibility: 'private' } }] },
    '/acme/payments/_apis/distributedtask/variablegroups': { value: [{ name: 'prod', variables: { DB_PASSWORD: { isSecret: true, value: null }, NORMAL: { value: 'LEAK' } } }] },
    '/acme/payments/_apis/serviceendpoint/endpoints': { value: [{ name: 'prod-sub', type: 'azurerm' }] },
    '/acme/payments/_apis/policy/configurations': { value: [] },
    '/acme/payments/_apis/git/repositories/r1/items': (u) => (u.searchParams.get('path') ? 'steps:\n  - script: codex exec hi\n' : { value: [{ path: '/azure-pipelines.yml', isFolder: false }] }),
    '/acme/payments/_apis/git/repositories/r1/commits': { value: [{ author: { name: 'Amy' } }] },
    '/acme/payments/_apis/build/definitions': { value: [{ id: 3, process: { yamlFilename: 'azure-pipelines.yml' } }] },
    '/acme/payments/_apis/build/builds': { value: [{ id: 8, startTime: '2026-11-20T00:00:00Z', reason: 'individualCI', result: 'succeeded' }] },
  };
  const fetchImpl = async (url) => {
    const u = new URL(url);
    let body = routes[u.pathname];
    if (typeof body === 'function') body = body(u);
    if (body === undefined) return new Response('missing', { status: 404 });
    return new Response(typeof body === 'string' ? body : JSON.stringify(body));
  };
  const s = await collectAzure({ org: 'acme', project: 'payments', token: 't', now: '2026-12-01T00:00:00Z', fetchImpl });
  assert.ok(!JSON.stringify(s).includes('LEAK'));
  assert.equal(s.repos[0].variableGroups[0].variables.find((v) => v.name === 'DB_PASSWORD').secret, true);
  assert.equal(review(s).agents[0].vendor, 'Codex');
});
