#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { collectAzure } from '../src/azure/collect.js';
import { collectBitbucket } from '../src/bitbucket/collect.js';
import { fileCache } from '../src/cache.js';
import { matchAgents, matchMcpTargets, printAgent, printAgents, printCatalog, printCatalogCheck, printDrift, printEvaluate, printFindingsList, printInventory, printMcpTargets, printReview } from '../src/cli.js';
import { COMMAND_HELP, HELP, NAME, VERSION } from '../src/help.js';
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

const { values: o, positionals: [cmd, ...args] } = (() => {
  try {
    return parseArgs({
      allowPositionals: true,
      options: {
        org: { type: 'string' }, user: { type: 'string' }, repo: { type: 'string', multiple: true }, all: { type: 'boolean' }, group: { type: 'string' }, project: { type: 'string', multiple: true },
        workspace: { type: 'string' },
        out: { type: 'string', default: 'review-out' }, days: { type: 'string', default: '90' }, 'max-runs': { type: 'string' }, 'max-repos': { type: 'string' },
        url: { type: 'string' }, cache: { type: 'string' }, 'save-snapshot': { type: 'string' }, previous: { type: 'string' }, email: { type: 'string' }, 'no-duo': { type: 'boolean' }, 'fail-on': { type: 'string' },
        platform: { type: 'string' }, visibility: { type: 'string' }, help: { type: 'boolean', short: 'h' },
        version: { type: 'boolean', short: 'v' }, quiet: { type: 'boolean', short: 'q' },
        root: { type: 'string', multiple: true }, catalog: { type: 'string' }, json: { type: 'boolean' }, query: { type: 'string' },
        find: { type: 'string', multiple: true }, search: { type: 'string', multiple: true }, public: { type: 'boolean' }, 'no-history': { type: 'boolean' },
      },
    });
  } catch (e) {
    console.error(`error: ${e.message}`);
    console.error(`  ${NAME} --help`);
    process.exit(1);
  }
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
  if (o.version || cmd === 'version') {
    console.log(`${NAME} ${VERSION}`);
    return;
  }
  if (cmd === 'help') {
    const topic = args[0];
    if (topic && COMMAND_HELP[topic]) console.log(COMMAND_HELP[topic]);
    else if (topic) die(`unknown command "${topic}". ${NAME} --help`);
    else console.log(HELP);
    return;
  }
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
    default: die(`unknown command "${cmd}". ${NAME} --help`);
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
