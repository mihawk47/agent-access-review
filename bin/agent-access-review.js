#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { fileCache } from '../src/cache.js';
import { collectGithub } from '../src/github/collect.js';
import { collectGitlab } from '../src/gitlab/collect.js';
import { scanLocal } from '../src/local.js';
import { evaluatePolicy } from '../src/propose.js';
import { writeOutputs } from '../src/report/index.js';
import { review, SEVERITIES } from '../src/review.js';
import { arr, parseYaml } from '../src/util.js';

const HELP = `agent-access-review — read-only access review for AI agents on GitHub and GitLab

Usage:
  agent-access-review github --org <org> | --repo <owner/name>   (token: GITHUB_TOKEN)
  agent-access-review gitlab --group <group> | --project <group/name>   (token: GITLAB_TOKEN)
  agent-access-review gitlab --all        every project on the instance (GitLab administrator)
  agent-access-review scan <dir> [--platform github|gitlab] [--visibility public|private]
  agent-access-review report <snapshot.json>...
  agent-access-review evaluate <snapshot.json> <policy.yml>
  agent-access-review demo

Options:
  --out <dir>            Output directory (default: review-out)
  --days <n>             Look-back window (default: 90)
  --max-runs <n>         Cap on runs read (GitHub: per workflow, 100; GitLab: jobs per project, 5000)
  --max-repos <n>        Cap on repositories or projects (default: 500)
  --url <url>            GitHub API URL or GitLab instance URL for self-hosted
  --cache <dir>          Reuse finished GitHub job details from a previous review
  --save-snapshot <file> Save collected data for later re-analysis
  --no-duo               Skip GitLab Duo agents and flows
  --fail-on <severity>   Exit 2 if a finding at or above this severity exists
  --quiet                No progress output
`;

const { values: o, positionals: [cmd, ...args] } = (() => {
  try {
    return parseArgs({
      allowPositionals: true,
      options: {
        org: { type: 'string' }, repo: { type: 'string', multiple: true }, all: { type: 'boolean' }, group: { type: 'string' }, project: { type: 'string', multiple: true },
        out: { type: 'string', default: 'review-out' }, days: { type: 'string', default: '90' }, 'max-runs': { type: 'string' }, 'max-repos': { type: 'string' },
        url: { type: 'string' }, cache: { type: 'string' }, 'save-snapshot': { type: 'string' }, 'no-duo': { type: 'boolean' }, 'fail-on': { type: 'string' },
        platform: { type: 'string' }, visibility: { type: 'string' }, quiet: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
      },
    });
  } catch (e) { console.error(e.message); process.exit(1); }
})();

const die = (m) => { console.error(`error: ${m}`); process.exit(1); };
const int = (k) => { if (o[k] == null) return undefined; const n = Number(o[k]); if (!Number.isInteger(n) || n < 1) die(`--${k} must be a positive integer`); return n; };
const load = (f) => arr(JSON.parse(fs.readFileSync(f, 'utf8')));
const log = o.quiet ? () => {} : (m) => console.error(m);

async function main() {
  if (!cmd || o.help) { console.log(HELP); return; }
  if (o['fail-on'] && !SEVERITIES.includes(o['fail-on'])) die(`--fail-on must be one of ${SEVERITIES.join(', ')}`);
  if (o.platform && !['github', 'gitlab'].includes(o.platform)) die('--platform must be github or gitlab');
  const common = { days: int('days'), maxRuns: int('max-runs'), maxRepos: int('max-repos'), log };
  let snaps;
  switch (cmd) {
    case 'github': {
      if (!o.org && !o.repo) die('pass --org or --repo');
      const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
      if (!token) log('warning: GITHUB_TOKEN is not set; only public data is visible');
      snaps = [await collectGithub({ ...common, org: o.org, repos: o.repo, token, apiUrl: o.url, cache: fileCache(o.cache) })];
      break;
    }
    case 'gitlab': {
      if (!o.group && !o.project && !o.all) die('pass --group, --project, or --all');
      if (o.all && (o.group || o.project)) die('--all cannot be combined with --group or --project');
      const token = process.env.GITLAB_TOKEN;
      if (!token) log('warning: GITLAB_TOKEN is not set; only public data is visible');
      snaps = [await collectGitlab({ ...common, group: o.group, projects: o.project, all: o.all, token, url: o.url, duo: !o['no-duo'] })];
      break;
    }
    case 'scan':
      if (!args[0]) die('pass a directory');
      snaps = scanLocal(args[0], { platform: o.platform, visibility: o.visibility });
      break;
    case 'report':
      if (!args.length) die('pass at least one snapshot file');
      snaps = args.flatMap(load);
      break;
    case 'demo': {
      const dir = fileURLToPath(new URL('../demo/', import.meta.url));
      snaps = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort().flatMap((f) => load(path.join(dir, f)));
      break;
    }
    case 'evaluate': {
      if (args.length < 2) die('pass a snapshot and a policy file');
      const policy = parseYaml(fs.readFileSync(args[1], 'utf8'));
      const agent = review(load(args[0])).agents.find((a) => a.id === policy?.agent);
      if (!agent) die(`agent "${policy?.agent}" not found in snapshot`);
      console.log(JSON.stringify(evaluatePolicy(agent, policy), null, 2));
      return;
    }
    default: die(`unknown command "${cmd}". Run with --help.`);
  }
  if (o['save-snapshot']) fs.writeFileSync(o['save-snapshot'], JSON.stringify(snaps.length === 1 ? snaps[0] : snaps), { mode: 0o600 });
  const r = review(snaps);
  writeOutputs(r, o.out);
  const s = r.summary;
  console.log(`${s.agents} agents, ${s.mcpServers} MCP servers, ${s.proposals} proposals, ${s.gaps} data gaps`);
  console.log(SEVERITIES.map((k) => `${k}: ${s.findings[k]}`).join('  '));
  for (const f of r.findings.filter((x) => x.severity === 'critical' || x.severity === 'high').slice(0, 10)) {
    const a = r.agents.find((x) => x.id === f.agentId);
    console.log(`  [${f.severity}] ${f.repo || a?.scope} ${a?.name || f.path}: ${f.message}`);
  }
  console.log(`Report: ${path.join(o.out, 'report.html')}`);
  if (o['fail-on'] && r.findings.some((f) => SEVERITIES.indexOf(f.severity) <= SEVERITIES.indexOf(o['fail-on']))) process.exitCode = 2;
}

main().catch((e) => die(e.message + (e.url ? ` (${e.url})` : '')));
