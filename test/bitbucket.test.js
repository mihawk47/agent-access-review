import assert from 'node:assert/strict';
import test from 'node:test';
import { collectBitbucket } from '../src/bitbucket/collect.js';
import { review } from '../src/review.js';

const YML = `
definitions:
  agents:
    reviewer:
      provider: claude
pipelines:
  pull-requests:
    '**':
      - step:
          name: review
          script:
            - agent: reviewer
            - echo "$BITBUCKET_PR_TITLE"
`;

const snap = (repo = {}) => ({
  platform: 'bitbucket', scope: 'acme', windowDays: 90, org: { workspaceVariables: [{ key: 'DEPLOY_TOKEN', secured: true }] }, gaps: [],
  repos: [{
    name: 'acme/api', private: false, defaultBranch: 'main', files: { 'bitbucket-pipelines.yml': YML },
    variables: [{ key: 'ANTHROPIC_API_KEY', secured: true }], environments: {},
    history: { status: 'complete', runs: [{ id: '1', at: '2026-11-02T00:00:00Z', event: 'pull-request', steps: [{ name: 'review' }] }] },
    ...repo,
  }],
});

test('bitbucket agent step sees injected credentials and pull request text', () => {
  const r = review(snap());
  assert.equal(r.agents.length, 1);
  assert.equal(r.agents[0].vendor, 'claude');
  assert.equal(r.agents[0].triggers[0].exposure, 'outsider-input');
  assert.equal(r.agents[0].grants.find((g) => g.name === 'DEPLOY_TOKEN').referenced, false);
  assert.ok(r.findings.some((f) => f.rule === 'exposed-credentials'));
  assert.equal(r.agents[0].proposal.status, 'proposed');
});

test('bitbucket collector drops variable values', async () => {
  const routes = {
    '/2.0/repositories/acme/api': { slug: 'api', full_name: 'acme/api', is_private: true, mainbranch: { name: 'main' }, links: { html: { href: 'https://bitbucket.org/acme/api' } } },
    '/2.0/workspaces/acme/pipelines-config/variables': { values: [{ key: 'WS_TOKEN', secured: true, value: '' }] },
    '/2.0/repositories/acme/api/src/main/bitbucket-pipelines.yml': YML,
    '/2.0/repositories/acme/api/src/main/': { values: [] },
    '/2.0/repositories/acme/api/pipelines_config/variables': { values: [{ key: 'API_KEY', secured: true, value: 'LEAK' }] },
    '/2.0/repositories/acme/api/environments': { values: [] },
    '/2.0/repositories/acme/api/filehistory/main/bitbucket-pipelines.yml': { values: [{ user: { nickname: 'amy' } }] },
    '/2.0/repositories/acme/api/pipelines/': { values: [{ uuid: '{p1}', created_on: '2026-11-20T00:00:00Z', state: { result: { name: 'SUCCESSFUL' } }, target: { selector: { type: 'pull-requests' } } }] },
    '/2.0/repositories/acme/api/pipelines/%7Bp1%7D/steps': { values: [{ name: 'review', state: { result: { name: 'SUCCESSFUL' } } }] },
  };
  const fetchImpl = async (url) => {
    const path = decodeURIComponent(new URL(url).pathname);
    const body = routes[path] ?? routes[new URL(url).pathname];
    if (body === undefined) return new Response('missing', { status: 404 });
    return new Response(typeof body === 'string' ? body : JSON.stringify(body));
  };
  const s = await collectBitbucket({ workspace: 'acme', repos: ['api'], token: 't', now: '2026-12-01T00:00:00Z', fetchImpl });
  assert.ok(!JSON.stringify(s).includes('LEAK'));
  assert.equal(review(s).agents[0].owner.owners[0], '@amy');
});
