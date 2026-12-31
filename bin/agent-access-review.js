#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { collectAzure } from '../src/azure/collect.js';
import { collectBitbucket } from '../src/bitbucket/collect.js';
import { fileCache } from '../src/cache.js';
import { matchAgents, matchMcpTargets, printAgent, printAgents, printCatalog, printCatalogCheck, printDrift, printEvaluate, printFindingsList, printInventory, printMcpTargets, printReview } from '../src/cli.js';
import { diffReviews } from '../src/drift.js';
import { collectGithub } from '../src/github/collect.js';
import { collectGitlab } from '../src/gitlab/collect.js';
import { scanLocal } from '../src/local.js';
import { loadCatalog } from '../src/mcp-catalog.js';
import { inventoryMcp } from '../src/mcp-inventory.js';
import { evaluatePolicy } from '../src/propose.js';
import { writeOutputs } from '../src/report/index.js';
import { review, SEVERITIES } from '../src/review.js';
import { arr, parseYaml } from '../src/util.js';

const HELP = `agent-access-review — read-only access review for AI agents on GitHub, GitLab, Bitbucket, and Azure DevOps

Usage:
  agent-access-review github --org <org> | --user <login> | --repo <owner/name> | --find agents|mcp | --search <query>
  agent-access-review gitlab --group <group> | --project <group/name>   (token: GITLAB_TOKEN)
  agent-access-review gitlab --all        every project on the instance (GitLab administrator)
  agent-access-review bitbucket --workspace <workspace> [--repo <slug>]   (token: BITBUCKET_TOKEN)
  agent-access-review azure --org <organization> [--project <project>]   (token: AZURE_DEVOPS_TOKEN)
  agent-access-review scan <dir> [--platform github|gitlab|bitbucket|azure] [--visibility public|private]
  agent-access-review inventory-mcp [--root <dir>] [--catalog <file>] [--json]
  agent-access-review catalog show <file>
  agent-access-review catalog check <file> [snapshot.json] [--root <dir>] [--json]
  agent-access-review report <snapshot.json>... [--catalog <file>]
  agent-access-review agents [review.json|snapshot.json] [--query <text>]
  agent-access-review agent <id-or-name> [review.json|snapshot.json]
  agent-access-review findings [review.json|snapshot.json]
  agent-access-review mcp-targets [review.json|snapshot.json] [--query <text>]
  agent-access-review diff <previous-review.json> <current-review.json>
  agent-access-review evaluate <snapshot.json> <policy.yml>
  agent-access-review demo

A review prints agents, access, findings, and gaps in the terminal, and still writes the HTML report.
Run a command with --help for its options and examples.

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
  --catalog <file>       Approved MCP catalog. Servers outside it are findings.
  --query <text>         Filter agents by name, repository, owner, or grant.
  --json                 Print machine-readable JSON to stdout.
  --no-duo               Skip GitLab Duo agents and flows
  --fail-on <severity>   Exit 2 if a finding at or above this severity exists
  --quiet                Write output files and print no summary.

Examples:
  agent-access-review demo
  agent-access-review agents --query triage
  agent-access-review agent "Issue triage"
  GITHUB_TOKEN=... agent-access-review github --org acme
`;

const COMMAND_HELP = {
  github: `agent-access-review github — review AI agents in a GitHub organization, user account, or repositories

Usage:
  agent-access-review github --org <org>
  agent-access-review github --user <login>
  agent-access-review github --repo <owner/name>
  agent-access-review github --find agents|mcp [--user <login>|--org <org>] [--public] [--no-history]
  agent-access-review github --search <query> [--user <login>|--org <org>] [--public] [--no-history]

Prints agents, access, MCP targets, findings, and gaps. Writes review-out/, including the HTML report.
Token: GITHUB_TOKEN or GH_TOKEN. --find and --search need a token with code search access.

--org remains the main path for a GitHub organization (apps, org secrets, Copilot policy).
--user reviews a personal account. --find and --search can run with --org, with --user,
or with neither; pass --public to stay on public repositories.

  --org <org>            GitHub organization to review
  --user <login>         Personal GitHub account to review
  --repo <owner/name>    One repository. Repeatable.
  --find agents|mcp      Discover files with code search, then review those repos
  --search <query>       GitHub code search query. Repeatable.
  --public               Limit listing and search to public repositories
  --no-history           Skip run history. Faster for recon; unused-write is not produced.
  --url <url>            GitHub Enterprise API URL
  --cache <dir>          Reuse finished job details from a previous review
  --json                 Print the review JSON to stdout
  --out <dir>            Output directory (default: review-out)

Examples:
  GITHUB_TOKEN=... agent-access-review github --org acme
  GITHUB_TOKEN=... agent-access-review github --org acme --find agents --public --no-history
  GITHUB_TOKEN=... agent-access-review github --org acme --find mcp --public
  GITHUB_TOKEN=... agent-access-review github --user mihawk47 --public
  GITHUB_TOKEN=... agent-access-review github --repo mihawk47/agent-access-review
  GITHUB_TOKEN=... agent-access-review github --find agents --public --no-history
  GITHUB_TOKEN=... agent-access-review github --search 'org:acme path:.github/workflows claude-code-action'
`,
  gitlab: `agent-access-review gitlab — review AI agents in a GitLab group, project, or instance

Usage:
  agent-access-review gitlab --group <group>
  agent-access-review gitlab --project <group/name>
  agent-access-review gitlab --all

Prints agents, access, findings, and gaps. Writes review-out/, including the HTML report.
Token: GITLAB_TOKEN. --all needs a GitLab administrator.

Examples:
  GITLAB_TOKEN=... agent-access-review gitlab --group acme
  GITLAB_TOKEN=... agent-access-review gitlab --all --url https://gitlab.example.com --max-repos 5000
`,
  bitbucket: `agent-access-review bitbucket — review AI agents in a Bitbucket Cloud workspace

Usage:
  agent-access-review bitbucket --workspace <workspace> [--repo <slug>]

Prints agents, access, findings, and gaps. Writes review-out/, including the HTML report.
Token: BITBUCKET_TOKEN. Pass --email when the token is an Atlassian API token.

Examples:
  BITBUCKET_TOKEN=... agent-access-review bitbucket --workspace acme
  BITBUCKET_TOKEN=... BITBUCKET_EMAIL=you@example.com agent-access-review bitbucket --workspace acme --repo api
`,
  azure: `agent-access-review azure — review AI agents in an Azure DevOps organization

Usage:
  agent-access-review azure --org <organization> [--project <project>]

Prints agents, access, findings, and gaps. Writes review-out/, including the HTML report.
Token: AZURE_DEVOPS_TOKEN.

Examples:
  AZURE_DEVOPS_TOKEN=... agent-access-review azure --org acme
  AZURE_DEVOPS_TOKEN=... agent-access-review azure --org acme --project payments
`,
  scan: `agent-access-review scan — review agent configs in a local checkout

Usage:
  agent-access-review scan <dir> [--platform github|gitlab|bitbucket|azure] [--visibility public|private]

No network access. History is unavailable, so unused grants and proposals are not produced.

Examples:
  agent-access-review scan .
  agent-access-review scan . --fail-on high
`,
  'inventory-mcp': `agent-access-review inventory-mcp — list MCP servers on this machine

Usage:
  agent-access-review inventory-mcp [--root <dir>] [--catalog <file>] [--json] [--out <dir>]

Reads known user, managed, and project MCP config files. Prints a table of servers,
findings, and gaps. Also writes review-out/, including the HTML report.

  --root <dir>       Project directory to search. Repeatable. Default: recent IDE workspaces.
  --catalog <file>   Mark each server approved or unapproved.
  --json             Print the review JSON to stdout.
  --out <dir>        Output directory (default: review-out)
  --save-snapshot    Save the inventory snapshot
  --fail-on          Exit 2 if a finding at or above this severity exists

Examples:
  agent-access-review inventory-mcp --root .
  agent-access-review inventory-mcp --root . --catalog examples/mcp-allowlist.yml
`,
  catalog: `agent-access-review catalog — show or check an approved MCP catalog

Usage:
  agent-access-review catalog show <file>
  agent-access-review catalog check <file> [snapshot.json] [--root <dir>] [--json]

show prints the approved servers. check compares a snapshot, or a fresh inventory
when no snapshot is given, and prints approved or unapproved for each server.

Examples:
  agent-access-review catalog show examples/mcp-allowlist.yml
  agent-access-review catalog check examples/mcp-allowlist.yml --root .
`,
  report: `agent-access-review report — re-analyze saved snapshots

Usage:
  agent-access-review report <snapshot.json>... [--catalog <file>]

Prints the same terminal review as a live scan. Writes review-out/, including the HTML report.

Examples:
  agent-access-review report gh.snapshot.json gl.snapshot.json
  agent-access-review report review-out/../gh.snapshot.json --json
`,
  agents: `agent-access-review agents — list or search agents in a review

Usage:
  agent-access-review agents [review.json|snapshot.json] [--query <text>]

Reads review-out/review.json when no file is given. --query matches name, repository,
owner, platform, or grant.

Examples:
  agent-access-review agents
  agent-access-review agents --query triage
  agent-access-review agents demo/github.json --query contents
`,
  agent: `agent-access-review agent — show one agent's access, findings, and proposal

Usage:
  agent-access-review agent <id-or-name> [review.json|snapshot.json]

Reads review-out/review.json when no file is given. If the name matches more than
one agent, the matching list is printed.

Examples:
  agent-access-review agent "Issue triage"
  agent-access-review agent github-acme-payments-api-github-workflows-triage-yml-triage-b5875b
`,
  findings: `agent-access-review findings — list findings and gaps from a review

Usage:
  agent-access-review findings [review.json|snapshot.json]

Examples:
  agent-access-review findings
  agent-access-review findings review-out/review.json --json
`,
  'mcp-targets': `agent-access-review mcp-targets — list MCP hosts and packages from a review

Usage:
  agent-access-review mcp-targets [review.json|snapshot.json] [--query <text>]

Reads review-out/review.json when no file is given. Use this after a public or org
review to see which MCP servers a supply-chain compromise would reach.

Examples:
  agent-access-review mcp-targets
  agent-access-review mcp-targets --query unpinned
  agent-access-review mcp-targets review-out/review.json --json
`,
  diff: `agent-access-review diff — compare two review.json files

Usage:
  agent-access-review diff <previous-review.json> <current-review.json>

Prints added and removed agents, grant changes, and new or resolved findings.
Pass --json for the machine-readable drift object.

Examples:
  agent-access-review diff previous-review.json review-out/review.json
`,
  evaluate: `agent-access-review evaluate — replay a policy against past runs

Usage:
  agent-access-review evaluate <snapshot.json> <policy.yml>

Prints how many past runs would fail or may be affected. Pass --json for the
machine-readable result.

Examples:
  agent-access-review evaluate gh.snapshot.json review-out/proposals/<agent>.yml
`,
  demo: `agent-access-review demo — review the fictional demo organizations

Usage:
  agent-access-review demo [--out <dir>] [--json]

Examples:
  agent-access-review demo
  agent-access-review demo --out review-out
`,
};

const { values: o, positionals: [cmd, ...args] } = (() => {
  try {
    return parseArgs({
      allowPositionals: true,
      options: {
        org: { type: 'string' }, user: { type: 'string' }, repo: { type: 'string', multiple: true }, all: { type: 'boolean' }, group: { type: 'string' }, project: { type: 'string', multiple: true },
        workspace: { type: 'string' },
        out: { type: 'string', default: 'review-out' }, days: { type: 'string', default: '90' }, 'max-runs': { type: 'string' }, 'max-repos': { type: 'string' },
        url: { type: 'string' }, cache: { type: 'string' }, 'save-snapshot': { type: 'string' }, previous: { type: 'string' }, email: { type: 'string' }, 'no-duo': { type: 'boolean' }, 'fail-on': { type: 'string' },
        platform: { type: 'string' }, visibility: { type: 'string' }, quiet: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
        root: { type: 'string', multiple: true }, catalog: { type: 'string' }, json: { type: 'boolean' }, query: { type: 'string' },
        find: { type: 'string', multiple: true }, search: { type: 'string', multiple: true }, public: { type: 'boolean' }, 'no-history': { type: 'boolean' },
      },
    });
  } catch (e) { console.error(e.message); process.exit(1); }
})();

const die = (m) => { console.error(`error: ${m}`); process.exit(1); };
const int = (k) => { if (o[k] == null) return undefined; const n = Number(o[k]); if (!Number.isInteger(n) || n < 1) die(`--${k} must be a positive integer`); return n; };
const load = (f) => arr(JSON.parse(fs.readFileSync(f, 'utf8')));
const log = o.quiet ? () => {} : (m) => console.error(m);

function loadReview(file) {
  const p = file || path.join(o.out, 'review.json');
  if (!fs.existsSync(p)) die(`no review at ${p}. Run a review first, or pass a review.json or snapshot. Example: agent-access-review demo`);
  const data = JSON.parse(fs.readFileSync(p, 'utf8'));
  if (data && !Array.isArray(data) && data.summary && Array.isArray(data.agents)) return data;
  return review(arr(data), { catalog: o.catalog ? loadCatalog(o.catalog) : undefined });
}

function inspect(file) {
  const r = loadReview(file);
  if (cmd === 'agents') {
    const agents = matchAgents(r, o.query);
    if (o.json) console.log(JSON.stringify(agents, null, 2));
    else if (!o.quiet) printAgents(r, agents);
    return;
  }
  if (cmd === 'findings') {
    if (o.json) console.log(JSON.stringify({ findings: r.findings, gaps: r.gaps }, null, 2));
    else if (!o.quiet) printFindingsList(r);
    return;
  }
  if (cmd === 'mcp-targets') {
    const targets = matchMcpTargets(r, o.query);
    if (o.json) console.log(JSON.stringify(targets, null, 2));
    else if (!o.quiet) printMcpTargets(r, targets);
    return;
  }
  const query = args[0];
  if (!query) die('pass an agent id or name. Example: agent-access-review agent "Issue triage"');
  const hits = matchAgents(r, query);
  if (!hits.length) die(`no agent matches "${query}". Example: agent-access-review agents --query ${query}`);
  if (hits.length > 1) {
    if (o.json) console.log(JSON.stringify(hits, null, 2));
    else {
      console.error(`error: ${hits.length} agents match "${query}". Pass a more specific name or id.`);
      printAgents(r, hits);
    }
    process.exitCode = 1;
    return;
  }
  if (o.json) console.log(JSON.stringify(hits[0], null, 2));
  else if (!o.quiet) printAgent(r, hits[0]);
}

async function main() {
  if (!cmd || (o.help && !COMMAND_HELP[cmd])) { console.log(HELP); return; }
  if (o.help) { console.log(COMMAND_HELP[cmd]); return; }
  if (o['fail-on'] && !SEVERITIES.includes(o['fail-on'])) die(`--fail-on must be one of ${SEVERITIES.join(', ')}`);
  if (o.platform && !['github', 'gitlab', 'bitbucket', 'azure'].includes(o.platform)) die('--platform must be github, gitlab, bitbucket, or azure');
  const common = { days: int('days'), maxRuns: int('max-runs'), maxRepos: int('max-repos'), log };
  let snaps;
  switch (cmd) {
    case 'github': {
      if (!o.org && !o.user && !o.repo && !o.search && !o.find) die('pass --org, --user, --repo, --find, or --search. Example: agent-access-review github --org acme');
      if (o.org && o.user) die('--org and --user cannot be combined');
      if (o.find && o.repo) die('--find cannot be combined with --repo');
      const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
      if ((o.find || o.search) && !token) die('code search needs GITHUB_TOKEN. Fine-grained tokens need Contents read on the repositories being searched.');
      if (!token) log('warning: GITHUB_TOKEN is not set; only public data is visible');
      const find = o.find?.includes('all') ? ['agents', 'mcp'] : o.find;
      if (find?.some((k) => !['agents', 'mcp'].includes(k))) die('--find must be agents, mcp, or all');
      snaps = [await collectGithub({
        ...common, org: o.org, user: o.user, repos: o.repo, token, apiUrl: o.url, cache: fileCache(o.cache),
        search: o.search, find, publicOnly: o.public, history: !o['no-history'],
      })];
      break;
    }
    case 'gitlab': {
      if (!o.group && !o.project && !o.all) die('pass --group, --project, or --all. Example: agent-access-review gitlab --group acme');
      if (o.all && (o.group || o.project)) die('--all cannot be combined with --group or --project');
      const token = process.env.GITLAB_TOKEN;
      if (!token) log('warning: GITLAB_TOKEN is not set; only public data is visible');
      snaps = [await collectGitlab({ ...common, group: o.group, projects: o.project, all: o.all, token, url: o.url, duo: !o['no-duo'] })];
      break;
    }
    case 'bitbucket': {
      if (!o.workspace) die('pass --workspace. Example: agent-access-review bitbucket --workspace acme');
      const token = process.env.BITBUCKET_TOKEN;
      if (!token) log('warning: BITBUCKET_TOKEN is not set; only public data is visible');
      snaps = [await collectBitbucket({ ...common, workspace: o.workspace, repos: o.repo, token, email: o.email || process.env.BITBUCKET_EMAIL, url: o.url })];
      break;
    }
    case 'azure': {
      if (!o.org) die('pass --org. Example: agent-access-review azure --org acme');
      const token = process.env.AZURE_DEVOPS_TOKEN;
      if (!token) log('warning: AZURE_DEVOPS_TOKEN is not set; only public data is visible');
      snaps = [await collectAzure({ ...common, org: o.org, project: Array.isArray(o.project) ? o.project[0] : o.project, repos: o.repo, token, url: o.url })];
      break;
    }
    case 'scan':
      if (!args[0]) die('pass a directory. Example: agent-access-review scan .');
      snaps = scanLocal(args[0], { platform: o.platform, visibility: o.visibility });
      break;
    case 'inventory-mcp':
      snaps = [inventoryMcp({ roots: o.root })];
      break;
    case 'catalog': {
      const [action, file, snap] = args;
      if (action === 'show') {
        if (!file) die('pass a catalog file. Example: agent-access-review catalog show examples/mcp-allowlist.yml');
        const catalog = loadCatalog(file);
        if (o.json) console.log(JSON.stringify(catalog, null, 2));
        else if (!o.quiet) printCatalog(catalog);
        return;
      }
      if (action !== 'check') die('pass catalog show <file> or catalog check <file>');
      if (!file) die('pass a catalog file. Example: agent-access-review catalog check examples/mcp-allowlist.yml --root .');
      o.catalog = file;
      snaps = snap ? load(snap) : [inventoryMcp({ roots: o.root })];
      break;
    }
    case 'report':
      if (!args.length) die('pass at least one snapshot file. Example: agent-access-review report gh.snapshot.json');
      snaps = args.flatMap(load);
      break;
    case 'demo': {
      const dir = fileURLToPath(new URL('../demo/', import.meta.url));
      snaps = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort().flatMap((f) => load(path.join(dir, f)));
      break;
    }
    case 'agents':
    case 'agent':
    case 'findings':
    case 'mcp-targets':
      inspect(cmd === 'agent' ? args[1] : args[0]);
      return;
    case 'diff': {
      if (args.length < 2) die('pass a previous review and a current review. Example: agent-access-review diff previous-review.json review-out/review.json');
      const drift = diffReviews(JSON.parse(fs.readFileSync(args[0], 'utf8')), JSON.parse(fs.readFileSync(args[1], 'utf8')));
      if (o.json) console.log(JSON.stringify(drift, null, 2));
      else if (!o.quiet) printDrift(drift);
      return;
    }
    case 'evaluate': {
      if (args.length < 2) die('pass a snapshot and a policy file. Example: agent-access-review evaluate gh.snapshot.json review-out/proposals/<agent>.yml');
      const policy = parseYaml(fs.readFileSync(args[1], 'utf8'));
      const agent = review(load(args[0])).agents.find((a) => a.id === policy?.agent);
      if (!agent) die(`agent "${policy?.agent}" not found in snapshot`);
      const result = evaluatePolicy(agent, policy);
      if (o.json) console.log(JSON.stringify(result, null, 2));
      else if (!o.quiet) printEvaluate(result);
      return;
    }
    default: die(`unknown command "${cmd}". Run with --help.`);
  }
  if (o['save-snapshot']) fs.writeFileSync(o['save-snapshot'], JSON.stringify(snaps.length === 1 ? snaps[0] : snaps), { mode: 0o600 });
  const r = review(snaps, { catalog: o.catalog ? loadCatalog(o.catalog) : undefined });
  if (o.previous) r.drift = diffReviews(JSON.parse(fs.readFileSync(o.previous, 'utf8')), r);
  writeOutputs(r, o.out);
  if (o.json) console.log(JSON.stringify(r, null, 2));
  else if (!o.quiet && cmd === 'catalog') printCatalogCheck(r);
  else if (!o.quiet && (cmd === 'inventory-mcp' || r.sources.every((s) => s.platform === 'mcp-inventory'))) printInventory(r, { out: o.out });
  else if (!o.quiet) printReview(r, { out: o.out });
  if (o['fail-on'] && r.findings.some((f) => SEVERITIES.indexOf(f.severity) <= SEVERITIES.indexOf(o['fail-on']))) process.exitCode = 2;
}

main().catch((e) => {
  if (e.syscall === 'uv_cwd') die('cannot read the current directory. cd to a readable folder such as your home directory and retry.');
  die(e.message + (e.url ? ` (${e.url})` : ''));
});
