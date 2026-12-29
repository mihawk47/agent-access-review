import { createClient } from '../http.js';
import { isMcpFile, summarizeMcp } from '../mcp.js';
import { arr, daysAgo, mapLimit, redact } from '../util.js';
import { isAzureCi } from './analyze.js';

const enc = encodeURIComponent;
const secretMeta = (name, v) => ({ name, secret: Boolean(v?.isSecret) });

async function values(api, path, { max = 1000 } = {}) {
  const items = [];
  let url = path;
  for (let n = 0; url && n < 40; n++) {
    const data = await api.get(url);
    const page = Array.isArray(data) ? data : arr(data?.value);
    for (const it of page) {
      if (items.length >= max) return { items, truncated: true };
      items.push(it);
    }
    const token = data?.continuationToken;
    if (!token) return { items, truncated: false };
    url = path + (path.includes('?') ? '&' : '?') + `continuationToken=${enc(token)}`;
  }
  return { items, truncated: true };
}

function policiesOf(configs, repoId, branch) {
  const ref = branch?.startsWith('refs/') ? branch : `refs/heads/${branch || 'main'}`;
  const mine = arr(configs).filter((c) => c.isEnabled !== false && (!c.settings?.scope || c.settings.scope.some((s) => (!s.repositoryId || s.repositoryId === repoId) && (!s.refName || s.refName === ref || s.matchKind === 'Prefix'))));
  const approvers = mine.find((c) => /minimum number of reviewers|approver count/i.test(c.type?.displayName || ''));
  const reset = mine.find((c) => /comment|work item|build/i.test(c.type?.displayName || '') === false && c.settings?.resetOnSourcePush != null);
  return {
    creatorVoteCounts: approvers ? approvers.settings?.creatorVoteCounts !== false : null,
    blockLastPusher: approvers ? Boolean(approvers.settings?.blockLastPusherVote) : null,
    resetOnPush: reset ? Boolean(reset.settings.resetOnSourcePush) : approvers ? Boolean(approvers.settings?.resetOnSourcePush) : null,
    bypass: null,
    buildValidation: mine.some((c) => /build/i.test(c.type?.displayName || '')),
  };
}

function fileText(raw) {
  const text = String(raw ?? '');
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed.content === 'string') return parsed.content;
  } catch { /* plain file content */ }
  return text;
}

export async function collectAzure({ org, project, repos: only, token, url = 'https://dev.azure.com', days = 90, maxRuns = 40, maxRepos = 500, concurrency = 3, fetchImpl, log = () => {}, now = new Date().toISOString() }) {
  const root = url.replace(/\/+$/, '');
  const api = createClient({
    baseUrl: root, fetchImpl,
    headers: { accept: 'application/json', ...(token ? { authorization: `Basic ${Buffer.from(`:${token}`).toString('base64')}` } : {}) },
  });
  const since = daysAgo(now, days);
  const snap = { schemaVersion: 1, platform: 'azure', scope: project ? `${org}/${project}` : org, mode: 'api', collectedAt: now, windowDays: days, org: {}, repos: [], gaps: [] };
  const gap = (scope, what, reason) => snap.gaps.push({ scope, what, reason: String(reason?.message || reason) });
  const attempt = async (scope, what, fn, fallback = null) => { try { return await fn(); } catch (e) { gap(scope, what, e); return fallback; } };
  gap(snap.scope, 'GitHub Copilot app sessions', 'Azure DevOps does not expose Copilot agent sessions. Those actions appear as the signed-in user.');

  const projects = project ? [{ name: project }] : (await values(api, `/${enc(org)}/_apis/projects?api-version=7.1`)).items;
  const found = [];
  for (const p of projects) {
    const repos = (await attempt(`${org}/${p.name}`, 'repositories', () => values(api, `/${enc(org)}/${enc(p.name)}/_apis/git/repositories?api-version=7.1`), { items: [] })).items;
    for (const r of repos) {
      if (r.isDisabled) continue;
      if (only?.length && !only.includes(r.name) && !only.includes(`${p.name}/${r.name}`)) continue;
      found.push({ project: p.name, repo: r });
      if (found.length >= maxRepos) break;
    }
    if (found.length >= maxRepos) { gap(snap.scope, 'repositories', `Stopped after ${maxRepos} repositories (raise --max-repos).`); break; }
  }

  const groupsByProject = {};
  const connectionsByProject = {};
  const policiesByProject = {};
  for (const name of [...new Set(found.map((x) => x.project))]) {
    groupsByProject[name] = await attempt(`${org}/${name}`, 'variable groups', async () => (await values(api, `/${enc(org)}/${enc(name)}/_apis/distributedtask/variablegroups?api-version=7.1`)).items.map((g) => ({
      name: g.name, shared: Boolean(g.isShared) || arr(g.variableGroupProjectReferences).length > 1,
      variables: Object.entries(g.variables || {}).map(([n, v]) => secretMeta(n, v)),
    })));
    connectionsByProject[name] = await attempt(`${org}/${name}`, 'service connections', async () => (await values(api, `/${enc(org)}/${enc(name)}/_apis/serviceendpoint/endpoints?api-version=7.1`)).items.map((e) => ({ name: e.name, type: e.type, shared: Boolean(e.isShared) })));
    policiesByProject[name] = await attempt(`${org}/${name}`, 'branch policies', async () => (await values(api, `/${enc(org)}/${enc(name)}/_apis/policy/configurations?api-version=7.1-preview.1`)).items);
  }

  snap.repos = await mapLimit(found, concurrency, async ({ project: proj, repo: r }) => {
    const full = `${org}/${proj}/${r.name}`;
    log(`azure: ${full}`);
    const branch = (r.defaultBranch || 'refs/heads/main').replace(/^refs\/heads\//, '');
    const repo = {
      name: full, project: `${org}/${proj}`, url: r.webUrl || null, visibility: r.project?.visibility || null, defaultBranch: branch,
      files: {}, mcp: {}, editors: {}, variableGroups: groupsByProject[proj], serviceConnections: connectionsByProject[proj],
      policies: policiesByProject[proj] ? policiesOf(policiesByProject[proj], r.id, branch) : null, history: {}, jobAuthScope: null, prPolicy: false,
    };
    const items = await attempt(full, 'file listing', () => api.get(`/${enc(org)}/${enc(proj)}/_apis/git/repositories/${enc(r.id)}/items?recursionLevel=Full&api-version=7.1`), { value: [] });
    const paths = arr(items?.value).filter((x) => !x.isFolder).map((x) => String(x.path || '').replace(/^\//, ''));
    const read = async (path) => redact(fileText(await api.text(`/${enc(org)}/${enc(proj)}/_apis/git/repositories/${enc(r.id)}/items?path=${enc('/' + path)}&includeContent=true&api-version=7.1`, { accept: 'text/plain' })));
    for (const path of paths.filter((p) => isAzureCi(p) || /(^|\/)CODEOWNERS$/.test(p) || /\.ya?ml$/.test(p) && /template/i.test(p)).slice(0, 40)) {
      await attempt(full, path, async () => { repo.files[path] = await read(path); });
    }
    // Local templates referenced by a pipeline.
    for (const text of Object.values(repo.files)) {
      for (const m of String(text).matchAll(/template:\s*([^\s#]+)/g)) {
        const t = m[1].replace(/^\.\//, '');
        if (repo.files[t] == null && paths.includes(t)) await attempt(full, t, async () => { repo.files[t] = await read(t); });
      }
    }
    for (const path of paths.filter(isMcpFile).slice(0, 20)) {
      await attempt(full, path, async () => {
        const s = summarizeMcp(path, redact(await read(path)));
        if (s.length) repo.mcp[path] = s;
      });
    }
    const ci = Object.keys(repo.files).filter(isAzureCi);
    if (!ci.length) return repo;
    repo.prPolicy = Boolean(repo.policies?.buildValidation);
    for (const path of ci) {
      await attempt(full, `last editor of ${path}`, async () => {
        const commits = await api.get(`/${enc(org)}/${enc(proj)}/_apis/git/repositories/${enc(r.id)}/commits?searchCriteria.itemPath=${enc('/' + path)}&$top=10&api-version=7.1`);
        const c = arr(commits?.value).find((x) => x.author?.name);
        if (c) repo.editors[path] = c.author.name;
      });
      const defs = await attempt(full, `pipeline for ${path}`, () => values(api, `/${enc(org)}/${enc(proj)}/_apis/build/definitions?yamlFilename=${enc(path)}&includeAllProperties=true&api-version=7.1`), { items: [] });
      const def = arr(defs?.items).find((d) => (d.process?.yamlFilename || '').replace(/^\//, '') === path) || arr(defs?.items)[0];
      if (!def) { repo.history[path] = { status: 'unavailable', note: 'No pipeline definition points at this file.', runs: [] }; continue; }
      const builds = await attempt(full, `builds of ${path}`, () => values(api, `/${enc(org)}/${enc(proj)}/_apis/build/builds?definitions=${def.id}&minTime=${enc(since)}&api-version=7.1`, { max: maxRuns }), { items: [], truncated: true });
      repo.history[path] = {
        status: builds?.truncated ? 'partial' : 'complete',
        note: builds?.truncated ? `Only the latest ${maxRuns} builds were read.` : null,
        runs: arr(builds?.items).map((b) => ({ id: b.id, at: b.startTime || b.queueTime, event: b.reason === 'pullRequest' ? 'pull-request' : 'ci', conclusion: b.result, url: b._links?.web?.href || null })),
      };
    }
    return repo;
  });
  log(`azure: ${api.requests} API requests`);
  return snap;
}
