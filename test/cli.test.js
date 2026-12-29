import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const cli = (...a) => execFileSync(process.execPath, [path.join(root, 'bin/agent-access-review.js'), ...a], { encoding: 'utf8' });
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'aar-cli-'));

test('demo prints agents, access, findings, and still writes HTML', () => {
  const out = tmp();
  const shown = cli('demo', '--out', out);
  assert.match(shown, /Agents/);
  assert.match(shown, /Issue triage/);
  assert.match(shown, /Access/);
  assert.match(shown, /contents/);
  assert.match(shown, /Findings/);
  assert.match(shown, /untrusted-input/);
  assert.match(shown, /Wrote .*report\.html/);
  assert.ok(fs.existsSync(path.join(out, 'report.html')));
  const agents = cli('agents', path.join(out, 'review.json'), '--query', 'triage');
  assert.match(agents, /Issue triage/);
  assert.doesNotMatch(agents, /Nightly audit/);
  const one = cli('agent', 'Issue triage', path.join(out, 'review.json'));
  assert.match(one, /Access and usage/);
  assert.match(one, /contents/);
  assert.match(one, /Proposed policy/);
  const findings = cli('findings', path.join(out, 'review.json'));
  assert.match(findings, /untrusted-input/);
  const evaluated = cli('evaluate', path.join(root, 'demo/github.json'), path.join(out, 'proposals', fs.readdirSync(path.join(out, 'proposals')).find((f) => f.startsWith('github-'))));
  assert.match(evaluated, /would fail/);
  const drift = cli('diff', path.join(out, 'review.json'), path.join(out, 'review.json'));
  assert.match(drift, /0 added agents/);
  assert.match(cli('github', '--help'), /github --org/);
  assert.match(cli('agent', '--help'), /Issue triage/);
});
