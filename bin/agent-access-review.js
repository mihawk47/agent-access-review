#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { collectAzure } from '../src/azure/collect.js';
import { collectBitbucket } from '../src/bitbucket/collect.js';
import { fileCache } from '../src/cache.js';
import { diffReviews } from '../src/drift.js';
import { collectGithub } from '../src/github/collect.js';
import { collectGitlab } from '../src/gitlab/collect.js';
import { scanLocal } from '../src/local.js';
import { inventoryMcp } from '../src/mcp-inventory.js';
import { evaluatePolicy } from '../src/propose.js';
import { writeOutputs } from '../src/report/index.js';
import { review, SEVERITIES } from '../src/review.js';
import { arr, parseYaml } from '../src/util.js';

const HELP = `agent-access-review — read-only access review for AI agents on GitHub, GitLab, Bitbucket, and Azure DevOps

Usage:
  agent-access-review github --org <org> | --repo <owner/name>   (token: GITHUB_TOKEN)
  agent-access-review gitlab --group <group> | --project <group/name>   (token: GITLAB_TOKEN)
  agent-access-review gitlab --all        every project on the instance (GitLab administrator)
  agent-access-review bitbucket --workspace <workspace> [--repo <slug>]   (token: BITBUCKET_TOKEN)
  agent-access-review azure --org <organization> [--project <project>]   (token: AZURE_DEVOPS_TOKEN)
  agent-access-review scan <dir> [--platform github|gitlab|bitbucket|azure] [--visibility public|private]
  agent-access-review inventory-mcp [--root <dir>]
  agent-access-review report <snapshot.json>...
  agent-access-review diff <previous-review.json> <current-review.json>
  agent-access-review evaluate <snapshot.json> <policy.yml>
  agent-access-review demo

Options:
  --out <dir>            Output directory (default: review-out)
  --days <n>             Look-back window (default: 90)
  --max-runs <n>         Cap on runs read (GitHub: per workflow, 100; GitLab: jobs per project, 5000)
  --max-repos <n>        Cap on repositories or projects (default: 500)
  --url <url>            API or instance URL for GitHub Enterprise, self-managed GitLab, or Azure DevOps Server
  --cache <dir>          Reuse finished GitHub job details from a previous review
  --save-snapshot <file> Save collected data for later re-analysis
  --previous <file>      Compare this review with an earlier review.json
  --email <email>        Atlassian account email, when BITBUCKET_TOKEN is an API token
  --root <dir>           Project directory to search for local MCP configs. Repeatable.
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
        workspace: { type: 'string' },
        out: { type: 'string', default: 'review-out' }, days: { type: 'string', default: '90' }, 'max-runs': { type: 'string' }, 'max-repos': { type: 'string' },
        url: { type: 'string' }, cache: { type: 'string' }, 'save-snapshot': { type: 'string' }, previous: { type: 'string' }, email: { type: 'string' }, 'no-duo': { type: 'boolean' }, 'fail-on': { type: 'string' },
        platform: { type: 'string' }, visibility: { type: 'string' }, quiet: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
        root: { type: 'string', multiple: true },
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
  if (o.platform && !['github', 'gitlab', 'bitbucket', 'azure'].includes(o.platform)) die('--platform must be github, gitlab, bitbucket, or azure');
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
    case 'bitbucket': {
      if (!o.workspace) die('pass --workspace');
      const token = process.env.BITBUCKET_TOKEN;
      if (!token) log('warning: BITBUCKET_TOKEN is not set; only public data is visible');
      snaps = [await collectBitbucket({ ...common, workspace: o.workspace, repos: o.repo, token, email: o.email || process.env.BITBUCKET_EMAIL, url: o.url })];
      break;
    }
    case 'azure': {
      if (!o.org) die('pass --org');
      const token = process.env.AZURE_DEVOPS_TOKEN;
      if (!token) log('warning: AZURE_DEVOPS_TOKEN is not set; only public data is visible');
      snaps = [await collectAzure({ ...common, org: o.org, project: Array.isArray(o.project) ? o.project[0] : o.project, repos: o.repo, token, url: o.url })];
      break;
    }
    case 'scan':
      if (!args[0]) die('pass a directory');
      snaps = scanLocal(args[0], { platform: o.platform, visibility: o.visibility });
      break;
    case 'inventory-mcp':
      snaps = [inventoryMcp({ roots: o.root })];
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
    case 'diff': {
      if (args.length < 2) die('pass a previous review and a current review');
      const drift = diffReviews(JSON.parse(fs.readFileSync(args[0], 'utf8')), JSON.parse(fs.readFileSync(args[1], 'utf8')));
      console.log(JSON.stringify(drift, null, 2));
      return;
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
  if (o.previous) r.drift = diffReviews(JSON.parse(fs.readFileSync(o.previous, 'utf8')), r);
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

main().catch((e) => {
  if (e.syscall === 'uv_cwd') die('cannot read the current directory. cd to a readable folder such as your home directory and retry.');
  die(e.message + (e.url ? ` (${e.url})` : ''));
});
