import assert from 'node:assert/strict';
import test from 'node:test';
import { jobsOf, loadConfig, sourcesFor } from '../src/gitlab/config.js';
import { review } from '../src/review.js';
import { parseYaml } from '../src/util.js';

const v = (key, o = {}) => ({ key, protected: false, masked: true, environment_scope: '*', ...o });
const run = (i, o = {}) => ({ id: i, job: 'ai', at: `2026-11-0${i}T00:00:00Z`, ref: 'main', event: 'schedule', ...o });
const CI = `ai:\n  rules:\n    - if: $CI_PIPELINE_SOURCE == "schedule"\n    - if: $CI_PIPELINE_SOURCE == "merge_request_event"\n  script:\n    - claude -p "review $CI_MERGE_REQUEST_TITLE"\n    - glab mr list\n`;
const snap = (repo = {}, org = {}) => ({
  platform: 'gitlab', scope: 'g', windowDays: 90, org, gaps: [],
  repos: [{ name: 'g/p', visibility: 'public', defaultBranch: 'main', files: { '.gitlab-ci.yml': CI }, variables: [v('ANTHROPIC_API_KEY'), v('GITLAB_TOKEN'), v('DB_PASSWORD'), v('PROD_KEY', { environment_scope: 'production' })],
    protectedBranches: ['main'], protectedTags: [], settings: { jobTokenPush: false, forkPipelinesInParent: true, protectMrPipelines: false }, history: { status: 'complete', runs: [run(1), run(2)] }, ...repo }],
});
const one = (s) => { const r = review(s); const a = r.agents[0]; return { r, a, g: (n) => a.grants.find((g) => g.name === n) }; };

test('resolves a file included from another project', () => {
  const files = {
    '.gitlab-ci.yml': 'include:\n  - project: acme/ci\n    file: agents.yml\n    ref: v1\n',
    'acme/ci//agents.yml@v1': 'include:\n  - local: shared.yml\nai:\n  script: claude -p hi\n',
    'acme/ci//shared.yml@v1': 'variables:\n  FROM_SHARED: "1"\n',
  };
  const { doc, unresolved } = loadConfig('.gitlab-ci.yml', files);
  assert.equal(unresolved.length, 0);
  assert.equal(doc.variables.FROM_SHARED, '1');
  assert.match(jobsOf(doc)[0].script, /claude -p hi/);
});

test('resolves includes, extends, references, and spec headers', () => {
  const files = {
    '.gitlab-ci.yml': 'spec:\n  inputs:\n    x:\n---\ninclude: ci/base.yml\njob:\n  extends: .base\n  script:\n    - !reference [.s, script]\n',
    'ci/base.yml': '.base:\n  image: node\n.s:\n  script: [codex exec hi]\n',
  };
  const [j] = jobsOf(loadConfig('.gitlab-ci.yml', files).doc);
  assert.equal(j.image, 'node');
  assert.match(j.script, /codex exec hi/);
  assert.ok(parseYaml('a: 1'));
});

test('evaluates rules', () => {
  assert.deepEqual(sourcesFor({ rules: [{ if: '$CI_PIPELINE_SOURCE == "web" || $CI_PIPELINE_SOURCE =~ /^sch/' }] }), ['web', 'schedule']);
  assert.ok(!sourcesFor({}).includes('merge_request_event'));
  assert.ok(!sourcesFor({ rules: [{ if: '$CI_PIPELINE_SOURCE == "push"' , when: 'never' }, { when: 'always' }] }).includes('push'));
  assert.equal(sourcesFor({ rules: [{ if: '$CI_COMMIT_BRANCH == "main"' }] }).length, 8);
  assert.deepEqual(sourcesFor({ only: ['merge_requests'] }), ['merge_request_event']);
});

test('ci job exposure and proposal', () => {
  const { a, g, r } = one(snap());
  assert.equal(g('GITLAB_TOKEN').usage, 'used');
  assert.equal(g('DB_PASSWORD').usage, 'possibly-used');
  assert.equal(g('PROD_KEY'), undefined);
  const p = a.proposal.policy;
  assert.deepEqual(p.allowed_pipeline_sources, ['schedule']);
  assert.deepEqual(p.isolate_variables, ['DB_PASSWORD']);
  assert.deepEqual(p.protect_variables, ['ANTHROPIC_API_KEY', 'GITLAB_TOKEN']);
  assert.equal(a.proposal.impact.wouldFail, 0);
  assert.equal(a.proposal.impact.mayBeAffected, 2);
  assert.ok(r.findings.some((f) => f.rule === 'exposed-credentials'));
  assert.ok(r.findings.some((f) => f.rule === 'untrusted-input'));
});

test('protected variables on merge request pipelines', () => {
  const { a, g } = one(snap({ variables: [v('GITLAB_TOKEN'), v('X_SECRET', { protected: true })], history: { status: 'complete', runs: [run(1, { event: 'merge_request_event', ref: 'refs/merge-requests/1/head' })] } }));
  assert.equal(g('X_SECRET').usage, 'unused');
  assert.equal(a.proposal.policy.protect_variables, undefined);
});

test('unreadable variables are acknowledged', () => {
  const { a, g } = one(snap({ variables: null, files: { '.gitlab-ci.yml': 'ai:\n  script: codex exec x --key $MY_SECRET\n' } }));
  assert.ok(a.notes.some((n) => /incomplete/.test(n)));
  assert.equal(g('MY_SECRET').scope, 'unknown');
});

test('known shared template', () => {
  const files = { '.gitlab-ci.yml': 'include:\n  - project: hosstio/gitlab-pipelines\n    file: pipelines/agents.yaml\n' };
  const r = review(snap({ files, variables: [v('ANTHROPIC_API_KEY')] }));
  assert.deepEqual(r.agents.map((a) => a.name), ['claude:work', 'claude:review', 'claude:scheduled']);
});

test('duo agents only receive declared variables', () => {
  const { a, r } = one(snap({
    files: { '.gitlab/duo/flows/h.yaml': 'image: node\ncommands: [codex exec "$AI_FLOW_INPUT"]\nvariables: [DB_PASSWORD]\n' },
    members: { bot: 40 },
    duo: { available: true, triggers: [{ id: 1, description: 'H', events: [0], configPath: '.gitlab/duo/flows/h.yaml', user: 'bot', history: { status: 'complete', runs: [run(1)] } }] },
  }));
  assert.equal(a.kind, 'duo-external');
  assert.deepEqual(a.grants.filter((g) => g.kind === 'secret').map((g) => g.name), ['DB_PASSWORD']);
  assert.equal(a.triggers[0].event, 'mention');
  assert.ok(r.findings.some((f) => f.rule === 'broad-access'));
});

test('group variables are shared across projects', () => {
  const s = snap({ variables: [] }, { groupVariables: [{ group: 'g', variables: [v('GITLAB_TOKEN')] }] });
  s.repos.push({ name: 'g/q', variables: [], files: { '.gitlab-ci.yml': 'd:\n  script: curl -H $GITLAB_TOKEN\n' } });
  assert.deepEqual(review(s).findings.find((f) => f.rule === 'shared-secret').evidence, ['g/q#d']);
});
