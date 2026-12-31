import { GITHUB_APPS } from '../catalog.js';
import { createClient } from '../http.js';
import { isMcpFile, summarizeMcp } from '../mcp.js';
import { CODEOWNERS_PATHS } from '../owners.js';
import { arr, daysAgo, mapLimit, redact, str, uniq } from '../util.js';
import { calleeKey, inspectWorkflow, isWorkflow, localRefs, parseCallee } from './analyze.js';
import { findQueries, qualifySearch, searchGithubRepos } from './search.js';

const COPILOT_SETUP = '.github/workflows/copilot-setup-steps.yml';
const isCopilotRun = (p) => /^dynamic\/(copilot-swe-agent\/|agents\/copilot-swe-agent)/.test(p || '');
const enc = (p) => p.split('/').map(encodeURIComponent).join('/');

export async function collectGithub({ org, user, repos: only, token, apiUrl = 'https://api.github.com', days = 90, maxRuns = 100, maxRepos = 500, concurrency = 4, cache = null, fetchImpl, log = () => {}, now = new Date().toISOString(), search, find, publicOnly = false, history: readHistory = true }) {
  const api = createClient({ baseUrl: apiUrl, fetchImpl, headers: { accept: 'application/vnd.github+json', ...(token ? { authorization: `Bearer ${token}` } : {}) } });
  const since = daysAgo(now, days);
  const snap = { schemaVersion: 1, platform: 'github', scope: org || user || only?.[0] || 'search', mode: 'api', collectedAt: now, windowDays: days, org: {}, repos: [], gaps: [] };
  const gap = (scope, what, reason) => snap.gaps.push({ scope, what, reason: String(reason?.message || reason) });
  const apiHost = new URL(apiUrl).host;
  if (apiHost !== 'api.github.com') gap(snap.scope, 'GitHub Enterprise Server', `Using ${apiHost}. Endpoints this server does not provide are listed as gaps.`);
  const attempt = async (scope, what, fn, fallback = null) => { try { return await fn(); } catch (e) { gap(scope, what, e); return fallback; } };
  const names = async (path) => (await api.list(path, { key: 'secrets' })).items.map((s) => s.name.toUpperCase());

  let repos;
  if (only?.length) repos = await Promise.all(only.map((r) => api.get(`/repos/${r}`)));
  else if (search || find) {
    const kinds = find === 'all' || find === true ? ['agents', 'mcp'] : arr(find);
    const queries = search
      ? arr(search).map((q) => qualifySearch(q, { org, user }))
      : findQueries({ org, user, find: kinds.length ? kinds : ['agents', 'mcp'] });
    const { names, failed } = await searchGithubRepos(api, queries, { maxRepos, gap, log });
    if (!names.length && failed && (org || user)) {
      gap('search', 'repositories', org
        ? 'Code search could not run; listing organization repositories instead.'
        : 'Code search could not run; listing the user account instead.');
      const r = org
        ? await api.list(`/orgs/${org}/repos?type=${publicOnly ? 'public' : 'all'}`, { max: maxRepos })
        : await api.list(`/users/${user}/repos?type=owner`, { max: maxRepos });
      if (r.truncated) gap(org || user, 'repositories', `Stopped after ${maxRepos} repositories (raise --max-repos).`);
      repos = publicOnly && !org ? r.items.filter((x) => !x.private) : r.items;
    } else {
      repos = await mapLimit(names, concurrency, (n) => api.get(`/repos/${n}`));
      if (publicOnly) repos = repos.filter((r) => !r.private);
    }
  } else if (user) {
    const r = await api.list(`/users/${user}/repos?type=owner`, { max: maxRepos });
    if (r.truncated) gap(user, 'repositories', `Stopped after ${maxRepos} repositories (raise --max-repos).`);
    repos = publicOnly ? r.items.filter((x) => !x.private) : r.items;
  } else {
    const r = await api.list(`/orgs/${org}/repos?type=${publicOnly ? 'public' : 'all'}`, { max: maxRepos });
    if (r.truncated) gap(org, 'repositories', `Stopped after ${maxRepos} repositories (raise --max-repos).`);
    repos = r.items;
  }
  repos = repos.filter((r) => !r.archived);

  if (org && publicOnly) {
    gap(org, 'organization settings', 'Skipped apps, org secrets, and Copilot policy on --public. Those endpoints need an org-admin token; public workflow and MCP files do not.');
  } else if (org) {
    const [def, inst, copilot, secrets] = await Promise.all([
      attempt(org, 'default workflow permissions', () => api.get(`/orgs/${org}/actions/permissions/workflow`)),
      attempt(org, 'installed GitHub Apps', () => api.list(`/orgs/${org}/installations`, { key: 'installations' })),
      attempt(org, 'Copilot cloud agent policy', async () => {
        const p = await api.get(`/orgs/${org}/copilot/coding-agent/permissions`);
        const out = { enabled: p.enabled_repositories, repos: [] };
        if (out.enabled === 'selected') out.repos = (await api.list(`/orgs/${org}/copilot/coding-agent/permissions/repositories`, { key: 'repositories', max: 5000 })).items.map((r) => r.full_name);
        return out;
      }),
      attempt(org, 'organization secrets', () => api.list(`/orgs/${org}/actions/secrets`, { key: 'secrets' })),
    ]);
    snap.org.defaultPermissions = def?.default_workflow_permissions || null;
    snap.org.copilot = copilot;
    snap.org.secrets = secrets ? secrets.items.map((s) => ({ name: s.name.toUpperCase(), visibility: s.visibility })) : null;
    snap.org.installations = inst ? inst.items.filter((i) => GITHUB_APPS[i.app_slug]).map((i) => ({ id: i.id, slug: i.app_slug, selection: i.repository_selection, permissions: i.permissions || {}, events: i.events || [], suspended: Boolean(i.suspended_at), url: i.html_url })) : null;
    for (const i of snap.org.installations || []) {
      if (i.selection !== 'selected') continue;
      try { i.repos = (await api.list(`/user/installations/${i.id}/repositories`, { key: 'repositories', max: 5000 })).items.map((r) => r.full_name); }
      catch (e) { gap(org, `repositories of app ${i.slug}`, e); }
    }
  } else {
    gap(snap.scope, 'organization settings', 'Scanned user or individual repositories; pass --org to include apps and the Copilot policy.');
  }

  const readFile = async (full, path, ref) => redact(await api.text(`/repos/${full}/contents/${enc(path)}?ref=${encodeURIComponent(ref)}`, { accept: 'application/vnd.github.raw+json' }));

  async function history(full, wf, detailed) {
    try {
      const r = await api.list(`/repos/${full}/actions/workflows/${wf.id}/runs?created=${encodeURIComponent('>=' + since)}&exclude_pull_requests=true`, { key: 'workflow_runs', max: maxRuns, maxPages: 10, keep: (x) => !['skipped', 'action_required', 'startup_failure'].includes(x.conclusion) });
      const runs = r.items.map((x) => ({ id: x.id, at: x.run_started_at || x.created_at, endedAt: x.updated_at, event: x.event, conclusion: x.conclusion, url: x.html_url }));
      let status = r.truncated ? 'partial' : 'complete';
      let note = r.truncated ? `Only the latest ${maxRuns} runs were read (raise --max-runs).` : null;
      if (detailed) {
        await mapLimit(runs, 4, async (run) => {
          // Finished runs never change, so their job details can be reused on the next review.
          const done = ['success', 'failure', 'cancelled', 'timed_out', 'neutral'].includes(run.conclusion);
          const cacheKey = `gh-jobs-${apiHost}-${run.id}`;
          const hit = done && cache ? await cache.get(cacheKey) : null;
          if (hit) { run.jobs = hit; return; }
          try {
            const j = await api.list(`/repos/${full}/actions/runs/${run.id}/jobs?filter=all`, { key: 'jobs', max: 300 });
            run.jobs = j.items.map((x) => ({ name: x.name, conclusion: x.conclusion, steps: arr(x.steps).map((s) => ({ name: s.name, conclusion: s.conclusion })) }));
            if (done && cache && !j.truncated) await cache.set(cacheKey, run.jobs);
          } catch (e) { status = 'partial'; note = `Some job details could not be read (${e.message}).`; }
        });
      }
      return { status, note, runs };
    } catch (e) { gap(full, `run history for ${wf.path}`, e); return { status: 'unavailable', note: e.message, runs: [] }; }
  }

  /** Side effects left by bots. Only scopes whose writes are visible here are marked covered. */
  async function activity(full) {
    try {
      const q = `since=${encodeURIComponent(since)}`;
      const [issues, comments, reviews] = await Promise.all([
        api.list(`/repos/${full}/issues?state=all&${q}`, { max: 1000 }),
        api.list(`/repos/${full}/issues/comments?${q}`, { max: 1000 }),
        api.list(`/repos/${full}/pulls/comments?${q}`, { max: 500 }),
      ]);
      const isBot = (u) => u && (u.type === 'Bot' || /\[bot\]$/.test(u.login) || u.login === 'Copilot');
      const actor = (u) => (/^copilot(-swe-agent)?(\[bot\])?$/i.test(u.login) ? 'Copilot' : u.login);
      const prs = new Set(issues.items.filter((i) => i.pull_request).map((i) => i.number));
      const events = [];
      for (const i of issues.items) if (isBot(i.user) && i.created_at >= since.slice(0, 19)) events.push({ id: i.id, actor: actor(i.user), at: i.created_at, event: i.pull_request ? 'pull request' : 'issue', scopes: i.pull_request ? ['pull-requests', 'contents'] : ['issues'], url: i.html_url });
      for (const c of comments.items) if (isBot(c.user)) { const n = Number(String(c.issue_url).split('/').pop()); events.push({ id: c.id, actor: actor(c.user), at: c.created_at, event: 'comment', scopes: prs.has(n) ? ['pull-requests', 'issues'] : ['issues'], url: c.html_url }); }
      for (const c of reviews.items) if (isBot(c.user)) events.push({ id: c.id, actor: actor(c.user), at: c.created_at, event: 'review comment', scopes: ['pull-requests'], url: c.html_url });
      // Labels, edits, and direct pushes are invisible here, so this only ever confirms use.
      return { status: issues.truncated || comments.truncated || reviews.truncated ? 'partial' : 'complete', events };
    } catch (e) { gap(full, 'bot activity', e); return null; }
  }

  const appRepos = new Set();
  for (const i of snap.org.installations || []) for (const r of i.selection === 'all' ? repos.map((x) => x.full_name) : arr(i.repos)) appRepos.add(r);

  const sampled = new Set([...appRepos].slice(0, 25));
  if (appRepos.size > sampled.size) gap(org, 'GitHub App activity', `Sampled 25 of ${appRepos.size} repositories.`);
  const collected = await mapLimit(repos, concurrency, async (r) => {
    const full = r.full_name;
    log(`github: ${full}`);
    const repo = { name: full, url: r.html_url, public: r.visibility ? r.visibility === 'public' : !r.private, defaultBranch: r.default_branch, files: {}, mcp: {}, editors: {}, history: {} };
    let paths;
    try {
      const tree = await api.get(`/repos/${full}/git/trees/${encodeURIComponent(r.default_branch)}?recursive=1`);
      paths = tree.tree.filter((t) => t.type === 'blob').map((t) => t.path);
      if (tree.truncated) {
        gap(full, 'file listing', 'Repository tree was truncated; nested MCP configs may be missing.');
        const dir = await api.get(`/repos/${full}/contents/.github/workflows`).catch(() => []);
        paths = uniq([...paths, ...arr(dir).map((d) => d.path), ...CODEOWNERS_PATHS.github]);
      }
    } catch (e) {
      if (e.status !== 409) gap(full, 'file listing', e); // 409 = empty repository
      return repo;
    }
    const have = new Set(paths);
    const fetchInto = (p) => attempt(full, p, async () => { repo.files[p] = await readFile(full, p, r.default_branch); });
    const wfs = paths.filter(isWorkflow);
    const co = CODEOWNERS_PATHS.github.find((p) => have.has(p));
    await mapLimit([...wfs, ...(co ? [co] : [])], 4, fetchInto);
    const extra = uniq(wfs.flatMap((p) => [
      ...localRefs(repo.files[p]).flatMap((d) => [`${d}/action.yml`, `${d}/action.yaml`]),
      ...(p.endsWith('.lock.yml') ? [p.replace(/\.lock\.yml$/, '.md')] : []),
    ])).filter((p) => have.has(p));
    await mapLimit(extra, 4, fetchInto);
    for (const p of paths.filter(isMcpFile).slice(0, 50)) {
      await attempt(full, p, async () => {
        const raw = await api.text(`/repos/${full}/contents/${enc(p)}?ref=${encodeURIComponent(r.default_branch)}`, { accept: 'application/vnd.github.raw+json' });
        const s = summarizeMcp(p, redact(raw));
        if (s.length) repo.mcp[p] = s;
      });
    }

    // Called workflows: local ones outside .github/workflows, and ones in other repositories.
    const fetched = new Set();
    for (let depth = 0; depth < 3; depth++) {
      const todo = [];
      for (const text of Object.values(repo.files)) {
        for (const m of str(text).matchAll(/^\s*(?:-\s*)?uses:\s*["']?([^\s"'#]+\.ya?ml(?:@[^\s"'#]+)?)/gm)) {
          const c = parseCallee(m[1]);
          if (!c) continue;
          const key = calleeKey(full, c);
          if (repo.files[key] != null || fetched.has(key)) continue;
          fetched.add(key);
          todo.push([key, c]);
        }
      }
      if (!todo.length) break;
      await mapLimit(todo, 4, ([key, c]) => attempt(full, `called workflow ${key}`, async () => {
        repo.files[key] = c.local ? await readFile(full, c.path, r.default_branch) : await readFile(c.repo, c.path, c.ref || 'HEAD');
      }));
    }
    const agentWfs = wfs.filter((p) => { try { return repo.files[p] && inspectWorkflow(p, repo.files[p], repo.files, repo); } catch { return false; } });
    const copilotOn = snap.org.copilot?.enabled === 'all' || arr(snap.org.copilot?.repos).includes(full) || have.has(COPILOT_SETUP);
    let registered = [];
    if (agentWfs.length || copilotOn || !snap.org.copilot) registered = (await attempt(full, 'workflow list', () => api.list(`/repos/${full}/actions/workflows`, { key: 'workflows' }), { items: [] })).items;
    const copilotWf = registered.find((w) => isCopilotRun(w.path));

    for (const p of [...agentWfs, ...(have.has(COPILOT_SETUP) ? [COPILOT_SETUP] : [])]) {
      const src = p.endsWith('.lock.yml') && have.has(p.replace(/\.lock\.yml$/, '.md')) ? p.replace(/\.lock\.yml$/, '.md') : p;
      await attempt(full, `last editor of ${src}`, async () => {
        const commits = await api.get(`/repos/${full}/commits?path=${encodeURIComponent(src)}&per_page=10`);
        const c = commits.find((x) => x.author?.login && x.author.type !== 'Bot');
        if (c) repo.editors[src] = `@${c.author.login}`;
      });
    }
    if (agentWfs.length) {
      const [def, sec, osec, envs] = await Promise.all([
        api.get(`/repos/${full}/actions/permissions/workflow`).catch((e) => { if (!snap.org.defaultPermissions) gap(full, 'default workflow permissions', e); return null; }),
        attempt(full, 'repository secrets', () => names(`/repos/${full}/actions/secrets`)),
        attempt(full, 'organization secrets for repository', () => names(`/repos/${full}/actions/organization-secrets`)),
        attempt(full, 'environments', () => api.list(`/repos/${full}/environments`, { key: 'environments', max: 100 })),
      ]);
      repo.defaultPermissions = def?.default_workflow_permissions || snap.org.defaultPermissions || null;
      repo.secrets = sec; repo.orgSecrets = osec; repo.environments = {};
      const allText = agentWfs.map((p) => repo.files[p]).join('\n');
      for (const e of arr(envs?.items)) {
        if (!allText.includes(e.name)) continue;
        repo.environments[e.name] = { protected: arr(e.protection_rules).some((x) => x.type === 'required_reviewers'), secrets: await attempt(full, `secrets of environment ${e.name}`, () => names(`/repos/${full}/environments/${encodeURIComponent(e.name)}/secrets`)) };
      }
      for (const p of agentWfs) {
        const wf = registered.find((w) => w.path === p);
        repo.history[p] = !readHistory ? { status: 'unavailable', note: 'Run history was skipped (--no-history).', runs: [] }
          : wf ? await history(full, wf, true) : { status: 'unavailable', note: 'Workflow is not registered with GitHub Actions.', runs: [] };
      }
    }
    if (copilotOn || copilotWf) {
      repo.copilotHistory = !readHistory ? { status: 'unavailable', note: 'Run history was skipped (--no-history).', runs: [] }
        : copilotWf ? await history(full, copilotWf, false) : { status: 'complete', runs: [] };
      [repo.agentSecrets, repo.agentOrgSecrets] = await Promise.all([
        attempt(full, 'agents secrets', () => names(`/repos/${full}/agents/secrets`)),
        attempt(full, 'organization agents secrets', () => names(`/repos/${full}/agents/organization-secrets`)),
      ]);
    }
    if (readHistory && (agentWfs.length || copilotWf || sampled.has(full))) repo.activity = await activity(full);
    return repo;
  });
  snap.repos = collected;

  for (const i of snap.org.installations || []) {
    const covered = i.selection === 'all' ? collected.map((r) => r.name) : i.repos;
    if (!covered) continue;
    const rs = collected.filter((r) => covered.includes(r.name));
    const complete = rs.length === covered.length && rs.every((r) => r.activity?.status === 'complete');
    i.activity = { status: complete ? 'complete' : 'partial', events: rs.flatMap((r) => arr(r.activity?.events).filter((e) => e.actor === `${i.slug}[bot]`)) };
  }
  log(`github: ${api.requests} API requests`);
  return snap;
}
