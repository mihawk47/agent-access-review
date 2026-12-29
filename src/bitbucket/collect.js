import { createClient } from '../http.js';
import { isMcpFile, summarizeMcp } from '../mcp.js';
import { arr, daysAgo, mapLimit, redact } from '../util.js';
import { isBitbucketCi } from './analyze.js';

const enc = encodeURIComponent;
const meta = (v) => ({ key: v.key, secured: Boolean(v.secured) });

function authHeaders(token, email) {
  if (email && token) return { authorization: `Basic ${Buffer.from(`${email}:${token}`).toString('base64')}` };
  if (token) return { authorization: `Bearer ${token}` };
  return {};
}

async function pages(api, path, { max = 1000, stop } = {}) {
  const items = [];
  let url = path + (path.includes('?') ? '&' : '?') + 'pagelen=100';
  for (let n = 0; url && n < 50; n++) {
    const data = await api.get(url);
    for (const it of arr(data?.values)) {
      if (stop?.(it)) return { items, truncated: false };
      if (items.length >= max) return { items, truncated: true };
      items.push(it);
    }
    url = data?.next || null;
  }
  return { items, truncated: Boolean(url) };
}

export async function collectBitbucket({ workspace, repos: only, token, email, url = 'https://api.bitbucket.org/2.0', days = 90, maxRuns = 50, maxRepos = 500, concurrency = 4, fetchImpl, log = () => {}, now = new Date().toISOString() }) {
  const api = createClient({ baseUrl: url, fetchImpl, headers: { accept: 'application/json', ...authHeaders(token, email) } });
  const since = daysAgo(now, days);
  const snap = { schemaVersion: 1, platform: 'bitbucket', scope: workspace, mode: 'api', collectedAt: now, windowDays: days, org: {}, repos: [], gaps: [] };
  const gap = (scope, what, reason) => snap.gaps.push({ scope, what, reason: String(reason?.message || reason) });
  const attempt = async (scope, what, fn, fallback = null) => { try { return await fn(); } catch (e) { gap(scope, what, e); return fallback; } };

  let repos;
  if (only?.length) repos = await Promise.all(only.map((slug) => api.get(`/repositories/${enc(workspace)}/${enc(slug)}`)));
  else {
    const r = await pages(api, `/repositories/${enc(workspace)}?role=member`, { max: maxRepos });
    if (r.truncated) gap(workspace, 'repositories', `Stopped after ${maxRepos} repositories (raise --max-repos).`);
    repos = r.items;
  }

  snap.org.workspaceVariables = await attempt(workspace, 'workspace variables', async () => (await pages(api, `/workspaces/${enc(workspace)}/pipelines-config/variables`)).items.map(meta));

  snap.repos = await mapLimit(repos, concurrency, async (r) => {
    const slug = r.slug || r.name;
    const full = r.full_name || `${workspace}/${slug}`;
    log(`bitbucket: ${full}`);
    const branch = r.mainbranch?.name || 'main';
    const repo = { name: full, url: r.links?.html?.href || null, private: r.is_private !== false, defaultBranch: branch, files: {}, mcp: {}, editors: {}, variables: null, environments: {}, history: null };
    const read = (path) => api.text(`/repositories/${enc(workspace)}/${enc(slug)}/src/${enc(branch)}/${path.split('/').map(enc).join('/')}`);
    try { repo.files['bitbucket-pipelines.yml'] = redact(await read('bitbucket-pipelines.yml')); } catch (e) { if (e.status !== 404) gap(full, 'bitbucket-pipelines.yml', e); }
    for (const p of ['CODEOWNERS', '.bitbucket/CODEOWNERS']) {
      try { repo.files[p] = redact(await read(p)); break; } catch { /* absent */ }
    }
    const root = await attempt(full, 'file listing', () => pages(api, `/repositories/${enc(workspace)}/${enc(slug)}/src/${enc(branch)}/`, { max: 200 }), { items: [] });
    for (const f of arr(root?.items).filter((x) => x.type === 'commit_file' && isMcpFile(x.path)).slice(0, 20)) {
      await attempt(full, f.path, async () => {
        const s = summarizeMcp(f.path, redact(await read(f.path)));
        if (s.length) repo.mcp[f.path] = s;
      });
    }
    if (!isBitbucketCi('bitbucket-pipelines.yml') || repo.files['bitbucket-pipelines.yml'] == null) return repo;

    repo.variables = await attempt(full, 'repository variables', async () => (await pages(api, `/repositories/${enc(workspace)}/${enc(slug)}/pipelines_config/variables`)).items.map(meta));
    const envs = await attempt(full, 'deployment environments', () => pages(api, `/repositories/${enc(workspace)}/${enc(slug)}/environments`), { items: [] });
    for (const env of arr(envs?.items)) {
      const name = env.name || env.environment_type?.name;
      if (!name) continue;
      repo.environments[name] = await attempt(full, `variables of ${name}`, async () => (await pages(api, `/repositories/${enc(workspace)}/${enc(slug)}/deployments_config/environments/${enc(env.uuid)}/variables`)).items.map(meta), []);
    }
    repo.forkPipelines = null;
    await attempt(full, `last editor of bitbucket-pipelines.yml`, async () => {
      const commits = await pages(api, `/repositories/${enc(workspace)}/${enc(slug)}/filehistory/${enc(branch)}/bitbucket-pipelines.yml`, { max: 10 });
      const c = commits.items.find((x) => x.user?.display_name || x.user?.nickname);
      if (c) repo.editors['bitbucket-pipelines.yml'] = c.user.nickname ? `@${c.user.nickname}` : c.user.display_name;
    });

    const pipes = await attempt(full, 'pipeline history', () => pages(api, `/repositories/${enc(workspace)}/${enc(slug)}/pipelines/?sort=-created_on`, { max: maxRuns, stop: (p) => p.created_on && p.created_on < since }), { items: [], truncated: true });
    const runs = [];
    for (const p of arr(pipes?.items)) {
      if (p.created_on && p.created_on < since) continue;
      const run = { id: p.uuid, at: p.created_on, event: p.target?.selector?.type || p.trigger?.name || 'pipeline', conclusion: p.state?.result?.name || p.state?.name, url: p.links?.html?.href || null, steps: null };
      try {
        const steps = await pages(api, `/repositories/${enc(workspace)}/${enc(slug)}/pipelines/${enc(p.uuid)}/steps`, { max: 100 });
        run.steps = steps.items.map((s) => ({ name: s.name || '', conclusion: s.state?.result?.name || s.state?.name }));
      } catch { /* history stays partial below */ }
      runs.push(run);
    }
    const detailed = runs.every((r) => r.steps);
    repo.history = { status: pipes?.truncated || !detailed ? 'partial' : 'complete', note: pipes?.truncated ? `Only the latest ${maxRuns} pipelines were read.` : detailed ? null : 'Some pipeline steps could not be read.', runs };
    return repo;
  });
  log(`bitbucket: ${api.requests} API requests`);
  return snap;
}
