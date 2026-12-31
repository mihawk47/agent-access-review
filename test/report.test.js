import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { summarizeMcp } from '../src/mcp.js';
import { codeownersFor } from '../src/owners.js';
import { renderHtml } from '../src/report/html.js';
import { review } from '../src/review.js';
import { redact } from '../src/util.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const cli = (...a) => execFileSync(process.execPath, [path.join(root, 'bin/agent-access-review.js'), ...a], { encoding: 'utf8' });
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'aar-'));

test('codeowners', () => {
  const t = '* @all\n/.github/ @sec\n*.yml @yaml\ndocs/ @d\n';
  assert.deepEqual(codeownersFor(t, '.github/workflows/a.yml'), ['@yaml']);
  assert.deepEqual(codeownersFor(t, '.github/x'), ['@sec']);
  assert.deepEqual(codeownersFor(t, 'a/docs/b'), ['@d']);
  assert.deepEqual(codeownersFor('* @a\n[Sec] @s\n.gitlab-ci.yml\n', '.gitlab-ci.yml', 'gitlab'), ['@a', '@s']);
});

test('mcp parsing and redaction', () => {
  const [s] = summarizeMcp('.mcp.json', '{ // c\n "mcpServers": { "a": { "url": "https://h.test/mcp?api_key=abcdef123456", "headers": { "Authorization": "Bearer ${TOK}" }, }, } }');
  assert.deepEqual(s.envVars, ['TOK']);
  assert.deepEqual(s.embeddedCredentials, ['query:api_key']);
  assert.equal(s.target, 'https://h.test/mcp');
  assert.equal(s.host, 'h.test');
  assert.ok(s.supplyChain.includes('remote'));
  assert.equal(summarizeMcp('.codex/config.toml', '[mcp_servers.x]\ncommand = "npx"\nargs = ["y"]\n')[0].target, 'npx y');
  assert.equal(redact('k=glpat-' + 'a'.repeat(20)), 'k=[REDACTED]');
  assert.equal(redact('https://u:${T}@h'), 'https://u:${T}@h');
});

test('html escapes untrusted values', () => {
  const r = review({ platform: 'github', scope: '<script>x</script>', repos: [], gaps: [{ scope: 's', what: '<img src=x>', reason: 'r' }] });
  const h = renderHtml(r);
  assert.ok(!h.includes('<script>x') && !h.includes('<img src=x>'));
});

test('demo end to end', () => {
  const out = tmp();
  cli('demo', '--out', out);
  const r = JSON.parse(fs.readFileSync(path.join(out, 'review.json'), 'utf8'));
  assert.deepEqual(new Set(r.agents.map((a) => a.platform)), new Set(['github', 'gitlab', 'bitbucket', 'azure']));
  assert.equal(JSON.parse(fs.readFileSync(path.join(out, 'findings.sarif'), 'utf8')).runs[0].results.length, r.findings.length);
  for (const a of r.agents.filter((x) => x.proposal.file)) {
    const res = JSON.parse(cli('evaluate', path.join(root, `demo/${a.platform}.json`), path.join(out, a.proposal.file), '--json'));
    assert.equal(res.wouldFail, 0);
    assert.equal(res.mayBeAffected, a.proposal.impact.mayBeAffected);
  }
  assert.throws(() => cli('demo', '--out', out, '--fail-on', 'high'), (e) => e.status === 2);
  const drift = JSON.parse(cli('diff', path.join(out, 'review.json'), path.join(out, 'review.json'), '--json'));
  assert.equal(drift.addedAgents.length, 0);
  assert.equal(drift.removedAgents.length, 0);
  assert.ok(r.summary.byPlatform.azure.agents >= 1);
});

test('local scan covers every platform', () => {
  const d = tmp();
  fs.mkdirSync(path.join(d, '.github/workflows'), { recursive: true });
  fs.writeFileSync(path.join(d, '.github/workflows/a.yml'), 'on: push\njobs:\n  a:\n    steps:\n      - run: codex exec hi\n');
  fs.writeFileSync(path.join(d, '.gitlab-ci.yml'), 'b:\n  script: bash run.sh\n');
  fs.writeFileSync(path.join(d, 'run.sh'), 'claude -p hi\n');
  fs.writeFileSync(path.join(d, 'bitbucket-pipelines.yml'), 'pipelines:\n  default:\n    - step:\n        name: review\n        script: ["gemini -p hi"]\n');
  fs.writeFileSync(path.join(d, 'azure-pipelines.yml'), 'steps:\n  - script: codex exec hi\n');
  const out = path.join(d, 'out');
  cli('scan', d, '--out', out);
  assert.equal(JSON.parse(fs.readFileSync(path.join(out, 'review.json'), 'utf8')).agents.length, 4);
});
