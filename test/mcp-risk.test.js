import assert from 'node:assert/strict';
import test from 'node:test';
import { classifyMcpTarget, summarizeMcp } from '../src/mcp.js';
import { review } from '../src/review.js';

test('classifies unpinned packages and remote hosts', () => {
  assert.deepEqual(classifyMcpTarget({ command: ['npx', '-y', '@modelcontextprotocol/server-github'] }).supplyChain, ['unpinned']);
  assert.equal(classifyMcpTarget({ command: ['npx', '-y', '@foo/bar@1.2.3'] }).pinned, true);
  assert.equal(classifyMcpTarget({ command: ['uvx', 'mcp-server-fetch==0.4.0'] }).pinned, true);
  assert.equal(classifyMcpTarget({ url: 'https://mcp.vendor.test/sse' }).host, 'mcp.vendor.test');
  assert.deepEqual(classifyMcpTarget({ url: 'https://mcp.vendor.test/sse' }).supplyChain, ['remote']);
  assert.equal(classifyMcpTarget({ url: 'http://127.0.0.1:3000/mcp' }).supplyChain.length, 0);
});

test('summarizeMcp keeps package and host, not secret values', () => {
  const [remote] = summarizeMcp('.mcp.json', '{"mcpServers":{"r":{"url":"https://mcp.vendor.test/sse?token=supersecretvalue"}}}');
  assert.equal(remote.host, 'mcp.vendor.test');
  assert.ok(remote.supplyChain.includes('remote'));
  assert.ok(!JSON.stringify(remote).includes('supersecretvalue'));
  const [pkg] = summarizeMcp('.mcp.json', '{"mcpServers":{"g":{"command":"npx","args":["-y","@foo/server"]}}}');
  assert.equal(pkg.package, '@foo/server');
  assert.equal(pkg.pinned, false);
});

test('review raises unpinned-mcp and third-party-mcp on public repos', () => {
  const r = review({
    platform: 'github', scope: 'o', repos: [{
      name: 'o/r', public: true, mcp: {
        '.mcp.json': [
          { name: 'github', target: 'npx -y @foo/server', package: '@foo/server', pinned: false, supplyChain: ['unpinned'], envVars: [], embeddedCredentials: [] },
          { name: 'saas', target: 'https://mcp.vendor.test/sse', host: 'mcp.vendor.test', supplyChain: ['remote'], envVars: [], embeddedCredentials: [] },
        ],
      }, files: {},
    }], gaps: [],
  });
  assert.ok(r.findings.some((f) => f.rule === 'unpinned-mcp' && f.severity === 'high'));
  assert.ok(r.findings.some((f) => f.rule === 'third-party-mcp' && /mcp.vendor.test/.test(f.message)));
  assert.equal(r.summary.unpinnedMcp, 1);
  assert.equal(r.summary.remoteMcp, 1);
  assert.equal(r.summary.mcpHosts, 1);
});
