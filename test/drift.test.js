import assert from 'node:assert/strict';
import test from 'node:test';
import { diffReviews } from '../src/drift.js';
import { review } from '../src/review.js';

const snap = (yml) => ({
  platform: 'bitbucket', scope: 'acme', windowDays: 90, org: { workspaceVariables: [] }, gaps: [],
  repos: [{ name: 'acme/api', private: true, defaultBranch: 'main', files: { 'bitbucket-pipelines.yml': yml }, variables: [], environments: {}, history: { status: 'complete', runs: [] } }],
});

test('drift reports added agents and findings', () => {
  const before = review(snap('pipelines:\n  default:\n    - step:\n        name: test\n        script: [npm test]\n'));
  const after = review(snap('pipelines:\n  default:\n    - step:\n        name: review\n        script: ["claude -p hi --dangerously-skip-permissions"]\n'));
  const d = diffReviews(before, after);
  assert.equal(d.addedAgents.length, 1);
  assert.ok(d.addedFindings.some((f) => f.rule === 'weakened-safeguards' || f.rule === 'idle-agent' || f.rule === 'no-owner'));
});
