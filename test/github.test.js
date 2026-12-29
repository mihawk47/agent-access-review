import assert from 'node:assert/strict';
import test from 'node:test';
import { findClis } from '../src/catalog.js';
import { evaluatePolicy } from '../src/propose.js';
import { review } from '../src/review.js';

const P = '.github/workflows/a.yml';
const run = (i, steps, event = 'issues') => ({ id: i, at: `2026-11-0${i}T10:00:00Z`, endedAt: `2026-11-0${i}T10:10:00Z`, event, jobs: [{ name: 'ai', conclusion: 'success', steps: steps.map(([name, conclusion = 'success']) => ({ name, conclusion })) }] });
const snap = (wf, repo = {}, org = {}) => ({
  platform: 'github', scope: 'o', collectedAt: '2026-12-01T00:00:00Z', windowDays: 90, org, gaps: [],
  repos: [{ name: 'o/r', public: true, defaultBranch: 'main', secrets: [], orgSecrets: [], files: { [P]: wf }, ...repo }],
});
const one = (s) => { const r = review(s); return { r, a: r.agents[0], g: (n) => r.agents[0].grants.find((g) => g.name === n), rules: r.findings.map((f) => f.rule) }; };

const WF = `
on: issues
jobs:
  ai:
    runs-on: ubuntu-latest
    permissions: { contents: write, issues: write }
    steps:
      - name: think
        uses: google-github-actions/run-gemini-cli@v0
        with: { gemini_api_key: "\${{ secrets.GEMINI_API_KEY }}", prompt: "hi \${{ github.event.issue.body }}" }
      - name: label
        env: { GH_TOKEN: "\${{ github.token }}" }
        run: gh issue edit 1 --add-label bug
      - name: push
        if: false
        run: git push
`;
const hist = (status = 'complete') => ({ [P]: { status, runs: [run(1, [['think'], ['label'], ['push', 'skipped']])] } });

test('detects non-interactive CLIs only', () => {
  assert.equal(findClis('claude -p "fix"')[0].vendor, 'Claude Code');
  assert.equal(findClis('npx @openai/codex@latest exec "x"')[0].vendor, 'Codex');
  assert.equal(findClis('claude \\\n  -p "x"').length, 1);
  assert.equal(findClis('npm i -g @anthropic-ai/claude-code\nclaude --version').length, 0);
  assert.equal(findClis('echo "run claude -p foo"').length, 0);
});

test('classifies usage and proposes a narrower policy', () => {
  const { a, g, r, rules } = one(snap(WF, { history: hist(), secrets: ['GEMINI_API_KEY'] }));
  assert.equal(g('issues').usage, 'used');
  assert.equal(g('contents').usage, 'unused');
  assert.equal(g('GEMINI_API_KEY').usage, 'used');
  assert.deepEqual(a.proposal.policy.permissions, { contents: 'read', issues: 'write' });
  assert.equal(a.proposal.impact.wouldFail, 0);
  assert.ok(rules.includes('unused-write') && rules.includes('no-owner'));
  assert.equal(r.findings.find((f) => f.rule === 'untrusted-input').severity, 'critical');
});

test('incomplete history never yields unused or a proposal', () => {
  const { a, g } = one(snap(WF, { history: hist('partial') }));
  assert.equal(g('contents').usage, 'unknown');
  assert.equal(a.proposal.status, 'insufficient-data');
  assert.equal(one(snap(WF)).g('issues').usage, 'unknown');
});

test('evaluating a stricter policy lists failing runs', () => {
  const { a } = one(snap(WF, { history: hist() }));
  const res = evaluatePolicy(a, { permissions: { contents: 'read' } });
  assert.equal(res.wouldFail, 1);
  assert.deepEqual(res.failedRuns[0].reasons, ['needed issues']);
});

test('opaque steps keep grants', () => {
  const wf = WF.replace('gh issue edit 1 --add-label bug', './scripts/do-things.sh');
  assert.equal(one(snap(wf, { history: hist() })).g('contents').usage, 'possibly-used');
});

test('claude gating and app identity', () => {
  const wf = (extra = '') => `on: issue_comment\njobs:\n  ai:\n    permissions: { id-token: write }\n    steps:\n      - uses: anthropics/claude-code-action@v1\n        with: { anthropic_api_key: x${extra} }\n`;
  let { a, g } = one(snap(wf()));
  assert.equal(a.triggers[0].exposure, 'outsider-input');
  assert.match(a.identity, /claude\[bot\]/);
  assert.equal(g('contents').via, 'claude app');
  ({ a } = one(snap(wf(', allowed_non_write_users: "*"'))));
  assert.equal(a.triggers[0].exposure, 'outsider-input', 'wildcard needs github_token');
  ({ a } = one(snap(wf(', allowed_non_write_users: "*", github_token: "${{ secrets.GITHUB_TOKEN }}"'))));
  assert.equal(a.triggers[0].exposure, 'outsider-starts');
});

test('claude allowlist is a boundary only outside auto mode', () => {
  const wf = (args) => `on: push\njobs:\n  ai:\n    permissions: { packages: write }\n    steps:\n      - name: c\n        uses: anthropics/claude-code-action@v1\n        with: { prompt: x, github_token: "\${{ github.token }}", claude_args: '${args}' }\n`;
  const h = { [P]: { status: 'complete', runs: [run(1, [['c']])] } };
  assert.equal(one(snap(wf('--allowedTools Read'), { history: h })).g('packages').usage, 'possibly-used');
  assert.equal(one(snap(wf('--permission-mode default --allowedTools Read'), { history: h })).g('packages').usage, 'unused');
});

test('fork pull requests and private repos are not flagged', () => {
  assert.ok(!one(snap(WF.replace('on: issues', 'on: pull_request'))).rules.includes('untrusted-input'));
  assert.ok(!one(snap(WF, { public: false })).rules.includes('untrusted-input'));
});

test('default permissions and shared org secrets', () => {
  const wf = WF.replace(/ *permissions:.*\n/, '').replace('GEMINI_API_KEY', 'DEPLOY_TOKEN');
  const s = snap(wf, { defaultPermissions: 'write', orgSecrets: ['DEPLOY_TOKEN'] }, { secrets: [{ name: 'DEPLOY_TOKEN', visibility: 'all' }] });
  s.repos.push({ name: 'o/other', files: { '.github/workflows/d.yml': 'on: push\njobs:\n  d:\n    steps:\n      - run: echo ${{ secrets.DEPLOY_TOKEN }}\n' } });
  const { g, r } = one(s);
  assert.equal(g('contents').level, 'write');
  assert.match(r.findings.find((f) => f.rule === 'shared-secret').evidence[0], /o\/other/);
  assert.equal(one(snap(wf)).g('GITHUB_TOKEN').level, 'unknown');
});

test('copilot, apps, and agentic workflows', () => {
  const lock = '# gh-aw-metadata: {"agent_id":"codex"}\non: issues\npermissions: {}\njobs:\n  activation: { steps: [] }\n  agent: { permissions: { contents: read }, steps: [] }\n  safe_outputs: { permissions: { issues: write }, steps: [] }\n';
  const s = snap('on: push\njobs: {}\n', { files: { '.github/workflows/x.lock.yml': lock }, agentSecrets: ['NPM_TOKEN'] },
    { copilot: { enabled: 'all' }, installations: [{ slug: 'cursor', selection: 'all', permissions: { contents: 'write' } }, { slug: 'some-ci', selection: 'all' }] });
  const r = review(s);
  assert.deepEqual(r.agents.map((a) => a.kind), ['agentic-workflow', 'copilot', 'app']);
  assert.ok(r.agents[0].grants.some((g) => g.via === 'safe outputs'));
  assert.ok(r.agents[1].grants.some((g) => g.name === 'NPM_TOKEN'));
});

test('invalid yaml is reported as a gap', () => {
  assert.equal(review(snap('a: [')).gaps.length, 1);
});

test('reusable workflows are reviewed through the caller', () => {
  const caller = 'on: issues\njobs:\n  call:\n    permissions: { contents: write, issues: write }\n    secrets: { GEMINI_API_KEY: "${{ secrets.GEMINI_API_KEY }}" }\n    uses: ./.github/workflows/agent.yml\n';
  const callee = 'on: workflow_call\njobs:\n  think:\n    runs-on: ubuntu-latest\n    permissions: { contents: read, issues: write }\n    steps:\n      - name: go\n        uses: google-github-actions/run-gemini-cli@v0\n        with: { gemini_api_key: "${{ secrets.GEMINI_API_KEY }}", prompt: hi }\n';
  const s = snap(caller, {
    files: { [P]: caller, '.github/workflows/agent.yml': callee },
    secrets: ['GEMINI_API_KEY'],
    history: { [P]: { status: 'complete', runs: [{ id: 1, at: '2026-11-01T10:00:00Z', endedAt: '2026-11-01T10:10:00Z', event: 'issues', jobs: [{ name: 'call / think', conclusion: 'success', steps: [{ name: 'go', conclusion: 'success' }] }] }] } },
  });
  const r = review(s);
  assert.equal(r.agents.length, 1);
  assert.match(r.agents[0].name, /call \/ think/);
  assert.equal(r.agents[0].path, '.github/workflows/agent.yml');
  assert.equal(r.agents[0].grants.find((g) => g.name === 'issues').level, 'write');
  assert.equal(r.agents[0].grants.find((g) => g.name === 'GEMINI_API_KEY').usage, 'used');
  assert.equal(r.agents[0].triggers[0].event, 'issues');
});

test('a missing called workflow is a data gap', () => {
  const caller = 'on: push\njobs:\n  call:\n    uses: acme/shared/.github/workflows/agent.yml@v1\n';
  const r = review(snap(caller));
  assert.ok(r.gaps.some((g) => /Called workflow/.test(g.reason)));
});
