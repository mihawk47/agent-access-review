import { MCP_FILES } from '../catalog.js';
import { createClient } from '../http.js';
import { isMcpFile, summarizeMcp } from '../mcp.js';
import { CODEOWNERS_PATHS } from '../owners.js';
import { arr, daysAgo, globToRegex, mapLimit, parseYaml, redact, uniq } from '../util.js';
import { findAgentJobs, isFlowFile } from './analyze.js';
import { includesOf, remoteKey } from './config.js';

// Keep metadata only. The API returns values; they are dropped here and never stored.
const varMeta = (v) => ({ key: v.key, protected: Boolean(v.protected), masked: Boolean(v.masked), hidden: Boolean(v.hidden), environment_scope: v.environment_scope || '*' });
const tokMeta = (t) => ({ name: t.name, scopes: t.scopes || [], accessLevel: t.access_level, lastUsedAt: t.last_used_at || null });

const VERSION = 'createdBy { username } ... on AiCatalogThirdPartyFlowVersion { definition }';
const CONSUMER = `id enabled serviceAccount { id username } item { name itemType foundational } pinnedItemVersion { ${VERSION} }`;
export const Q = {
  triggers: (ext) => `query($path: ID!) { project(fullPath: $path) { aiFlowTriggers(first: 50) { pageInfo { hasNextPage } nodes { id description eventTypes configPath user { id username } ${ext ? 'active lastRun { startedAt }' : ''} aiCatalogItemConsumer { ${CONSUMER} } } } } }`,
  configured: (ext) => `query($id: ProjectID!) { aiCatalogConfiguredItems(projectId: $id, includeInherited: true, includeFoundationalConsumers: true, first: 50) { nodes { ${CONSUMER} ${ext ? 'variables { key }' : ''} } } }`,
  sessions: `query($path: ID!, $id: AiFlowTriggerID!, $after: Time!) { project(fullPath: $path) { aiFlowTriggers(ids: [$id]) { nodes { sessions(createdAfter: $after, first: 100) { pageInfo { hasNextPage } nodes { id createdAt webUrl } } } } } }`,
};

const consumerOf = (c) => c && ({
  id: c.id, enabled: c.enabled, name: c.item?.name, type: c.item?.itemType, foundational: Boolean(c.item?.foundational),
  serviceAccount: c.serviceAccount?.username || null, accountId: c.serviceAccount?.id || null,
  createdBy: c.pinnedItemVersion?.createdBy?.username ? `@${c.pinnedItemVersion.createdBy.username}` : null,
  definition: c.pinnedItemVersion?.definition ? redact(c.pinnedItemVersion.definition) : null,
  variables: arr(c.variables).map((v) => v.key),
});

export async function collectGitlab({ group, projects: only, all = false, token, url = 'https://gitlab.com', days = 90, maxRuns = 5000, maxRepos = 500, concurrency = 4, duo = true, fetchImpl, log = () => {}, now = new Date().toISOString() }) {
  const root = url.replace(/\/+$/, '');
  const api = createClient({ baseUrl: `${root}/api/v4`, fetchImpl, headers: token ? { authorization: `Bearer ${token}` } : {} });
  const gql = (q, v) => api.graphql(`${root}/api/graphql`, q, v);
  const since = daysAgo(now, days);
  const sinceMs = Date.parse(since);
  const snap = { schemaVersion: 1, platform: 'gitlab', scope: all ? new URL(root).host : group || only[0], mode: 'api', collectedAt: now, windowDays: days, org: { groupVariables: [], accessTokens: [] }, repos: [], gaps: [] };
  const gap = (scope, what, reason) => snap.gaps.push({ scope, what, reason: String(reason?.message || reason) });
  const attempt = async (scope, what, fn, fallback = null) => { try { return await fn(); } catch (e) { gap(scope, what, e); return fallback; } };
  const E = encodeURIComponent;

  let projects;
  if (all) {
    // Administrators see every project on the instance, in every group and user namespace.
    if (!token) throw new Error('--all needs GITLAB_TOKEN of a GitLab administrator');
    const me = await api.get('/user');
    if (!me.is_admin) throw new Error(`--all needs a GitLab administrator; @${me.username} is not one. Use --group for the groups you can access.`);
    const r = await api.list('/projects?archived=false', { max: maxRepos });
    if (r.truncated) gap(snap.scope, 'projects', `Stopped after ${maxRepos} projects (raise --max-repos).`);
    projects = r.items;
    log(`gitlab: ${projects.length} projects on ${snap.scope}`);
  } else if (only?.length) projects = await Promise.all(only.map((p) => api.get(`/projects/${E(p)}`)));
  else {
    const r = await api.list(`/groups/${E(group)}/projects?include_subgroups=true&archived=false&with_shared=false`, { max: maxRepos });
    if (r.truncated) gap(group, 'projects', `Stopped after ${maxRepos} projects (raise --max-repos).`);
    projects = r.items;
  }

  // Variables are inherited from every ancestor group.
  const groups = uniq(projects.filter((p) => p.namespace?.kind !== 'user').flatMap((p) => {
    const parts = p.path_with_namespace.split('/').slice(0, -1);
    return parts.map((_, i) => parts.slice(0, i + 1).join('/'));
  }));
  await mapLimit(groups, concurrency, async (g) => {
    const vars = await attempt(g, 'group CI/CD variables', async () => (await api.list(`/groups/${E(g)}/variables`)).items.map(varMeta));
    snap.org.groupVariables.push({ group: g, variables: vars });
    const toks = await api.list(`/groups/${E(g)}/access_tokens?state=active`).catch(() => ({ items: [] }));
    snap.org.accessTokens.push(...toks.items.filter((t) => t.active !== false).map((t) => ({ ...tokMeta(t), where: g })));
  });
  if (all) {
    // Instance variables reach every project. Values are dropped like all other variable values.
    snap.org.instanceVariables = await attempt(snap.scope, 'instance CI/CD variables', async () => (await api.list('/admin/ci/variables')).items.map(varMeta));
  }

  let duoFailures = 0;
  async function collectDuo(p, repo) {
    const path = p.path_with_namespace;
    const either = async (build, vars) => { try { return await gql(build(true), vars); } catch { return gql(build(false), vars); } };
    const out = { available: false, triggers: [], configured: [] };
    try {
      const [t, c] = await Promise.all([either(Q.triggers, { path }), either(Q.configured, { id: `gid://gitlab/Project/${p.id}` })]);
      const conn = t.data?.project?.aiFlowTriggers;
      if (!conn || (conn.pageInfo?.hasNextPage && !arr(conn.nodes).length)) throw new Error(t.errors?.[0]?.message || 'not visible to this token');
      if (conn.pageInfo?.hasNextPage) gap(path, 'GitLab Duo triggers', 'Only the first 50 triggers were read.');
      out.available = true;
      out.configured = arr(c.data?.aiCatalogConfiguredItems?.nodes).map(consumerOf);
      for (const n of arr(conn.nodes)) {
        const tr = { id: n.id, description: n.description, events: n.eventTypes || [], configPath: n.configPath?.replace(/^\//, '') || null, user: n.user?.username || null, accountId: n.user?.id || null, active: n.active ?? true, consumerId: n.aiCatalogItemConsumer?.id || null, consumer: consumerOf(n.aiCatalogItemConsumer) };
        if (tr.active) {
          const last = n.lastRun;
          if ('lastRun' in n && (!last || Date.parse(last.startedAt) < sinceMs)) tr.history = { status: 'complete', runs: [] };
          else {
            try {
              const s = (await gql(Q.sessions, { path, id: n.id, after: since })).data?.project?.aiFlowTriggers?.nodes?.[0]?.sessions;
              if (!s) throw new Error('sessions not visible');
              tr.history = { status: s.pageInfo?.hasNextPage ? 'partial' : 'complete', runs: arr(s.nodes).map((x) => ({ id: x.id, at: x.createdAt, url: x.webUrl, event: 'session' })) };
            } catch (e) {
              tr.history = last ? { status: 'partial', note: 'Only the most recent run is known.', runs: [{ id: `${n.id}:last`, at: last.startedAt, event: 'session' }] } : { status: 'unavailable', note: `Session history unavailable (${e.message}).`, runs: [] };
            }
          }
        }
        out.triggers.push(tr);
      }
    } catch (e) {
      duoFailures++;
      if (duoFailures === 1) gap(snap.scope, 'GitLab Duo agents and flows', `${e.message} (first seen on ${path}). Duo Agent Platform needs GitLab 18.3 or later for flow triggers and 18.2 or later for catalog items; self-managed support starts at 18.4 and is generally available from 18.8.`);
    }
    repo.duo = out;
  }

  async function history(p) {
    const base = `/projects/${p.id}`;
    try {
      const jobs = await api.list(`${base}/jobs?scope[]=success&scope[]=failed&scope[]=canceled&scope[]=running`, { max: maxRuns, stop: (j) => Date.parse(j.created_at) < sinceMs });
      const ran = jobs.items.filter((j) => j.started_at);
      const pipes = await api.list(`${base}/pipelines?updated_after=${E(since)}`, { max: 5000 });
      const src = new Map(pipes.items.map((x) => [x.id, x.source]));
      for (const id of uniq(ran.map((j) => j.pipeline?.id).filter((id) => id && !src.has(id))).slice(0, 50)) {
        src.set(id, (await api.get(`${base}/pipelines/${id}`).catch(() => ({}))).source);
      }
      return {
        status: jobs.truncated ? 'partial' : 'complete', note: jobs.truncated ? `Only the latest ${maxRuns} jobs were read (raise --max-runs).` : null,
        runs: ran.map((j) => ({ id: j.id, job: j.name, at: j.started_at, ref: j.ref, tag: Boolean(j.tag), event: j.pipeline?.source || src.get(j.pipeline?.id) || null, conclusion: j.status, url: j.web_url })),
      };
    } catch (e) { gap(p.path_with_namespace, 'job history', e); return { status: 'unavailable', note: e.message, runs: [] }; }
  }

  snap.repos = await mapLimit(projects, concurrency, async (lite) => {
    const name = lite.path_with_namespace;
    log(`gitlab: ${name}`);
    const base = `/projects/${lite.id}`;
    const p = (await attempt(name, 'project settings', () => api.get(base))) || lite;
    const repo = {
      name, url: p.web_url, visibility: p.visibility, defaultBranch: p.default_branch, files: {}, mcp: {}, editors: {}, members: {},
      ciPath: p.ci_config_path || '.gitlab-ci.yml',
      settings: { jobTokenPush: p.ci_push_repository_for_job_token_allowed ?? null, forkPipelinesInParent: p.ci_allow_fork_pipelines_to_run_in_parent_project ?? null, protectMrPipelines: p.protect_merge_request_pipelines ?? null },
    };
    if (!p.default_branch || p.empty_repo) return repo;
    const ref = E(p.default_branch);
    const raw = (f) => api.text(`${base}/repository/files/${E(f)}/raw?ref=${ref}`);
    const fetchInto = (f) => attempt(name, f, async () => { repo.files[f] = redact(await raw(f)); });

    // List only the directories that can hold relevant config; a full recursive walk is costly on large projects.
    const ls = async (dir, recursive = false) => {
      try { return (await api.list(`${base}/repository/tree?ref=${ref}${dir ? `&path=${E(dir)}` : ''}${recursive ? '&recursive=true' : ''}`, { max: 3000 })).items; }
      catch (e) { if (e.status !== 404 || !dir) gap(name, `file listing ${dir || '/'}`, e); return []; }
    };
    const top = await ls('');
    const dirs = new Set(top.filter((t) => t.type === 'tree').map((t) => t.path));
    const wanted = uniq([...MCP_FILES, ...CODEOWNERS_PATHS.gitlab].filter((f) => f.includes('/')).map((f) => f.slice(0, f.lastIndexOf('/')))).filter((d) => dirs.has(d.split('/')[0]));
    const nested = await mapLimit(wanted, 4, (d) => ls(d));
    if (dirs.has('.gitlab')) nested.push(await ls('.gitlab/duo/flows', true));
    const paths = uniq([top, ...nested].flat().filter((t) => t.type === 'blob').map((t) => t.path));
    const have = new Set(paths);
    const external = /@|^https?:/.test(repo.ciPath);
    const tryFetch = async (f) => {
      try { repo.files[f] = redact(await raw(f)); return true; } catch (e) { if (e.status !== 404) gap(name, f, e); return false; }
    };

    if (!external && (have.has(repo.ciPath) || repo.ciPath.includes('/'))) await fetchInto(repo.ciPath);
    if (repo.files[repo.ciPath] != null || external) {
      // The lint endpoint expands includes from other projects, components, and remote URLs.
      let needsLint = external;
      try { needsLint ||= includesOf(parseYaml(repo.files[repo.ciPath])).length > 0; } catch { /* analyzer reports it */ }
      if (needsLint) {
        try {
          const lint = await api.get(`${base}/ci/lint`);
          if (lint?.merged_yaml) repo.mergedCi = redact(lint.merged_yaml); else throw new Error(arr(lint?.errors)[0] || 'no merged configuration returned');
        } catch (e) {
          gap(name, 'merged CI configuration', e);
          const queue = [repo.ciPath];
          while (queue.length && Object.keys(repo.files).length < 100) {
            let incs = [];
            try { incs = includesOf(parseYaml(repo.files[queue.shift()])); } catch { /* skip */ }
            for (const i of incs.filter((x) => x.local)) {
              let matches = [i.local];
              if (i.local.includes('*')) {
                const prefix = i.local.split('*')[0];
                const dir = prefix.includes('/') ? prefix.slice(0, prefix.lastIndexOf('/')) : '';
                matches = (await ls(dir, true)).map((x) => x.path).filter((x) => globToRegex(i.local).test(x));
              }
              for (const f of matches) {
                if (repo.files[f] == null) { await fetchInto(f); queue.push(f); }
              }
            }
            // Files from other projects the token can read. Their own local includes resolve within that project only.
            for (const i of incs.filter((x) => x.project && x.file && repo.files[remoteKey(x)] == null)) {
              const key = remoteKey(i);
              try {
                repo.files[key] = redact(await api.text(`/projects/${E(i.project)}/repository/files/${E(i.file)}/raw?ref=${E(i.ref || 'HEAD')}`));
                queue.push(key);
                // Its local includes live in that project; fetch them under the same key scheme.
                let inner = [];
                try { inner = includesOf(parseYaml(repo.files[key])).filter((x) => x.local && !x.local.includes('*')); } catch { /* skip */ }
                for (const l of inner.slice(0, 20)) {
                  const ref = i.ref || 'HEAD';
                  const lk = `${i.project}//${l.local}@${ref}`;
                  if (repo.files[lk] != null) continue;
                  try { repo.files[lk] = redact(await api.text(`/projects/${E(i.project)}/repository/files/${E(l.local)}/raw?ref=${E(ref)}`)); queue.push(lk); } catch { /* reported by the analyzer as unresolved */ }
                }
              } catch (err) { gap(name, `CI include ${i.project}/${i.file}`, err); }
            }
          }
        }
      }
      const ciText = repo.mergedCi || Object.values(repo.files).join('\n');
      const scripts = uniq([...ciText.matchAll(/(?:^|[\s"'/])((?:[\w.-]+\/)*[\w.-]+\.sh)\b/gm)].map((m) => m[1].replace(/^\.\//, ''))).filter((f) => have.has(f) || dirs.has(f.split('/')[0])).slice(0, 20);
      await mapLimit(scripts, 4, tryFetch);
    }
    const co = CODEOWNERS_PATHS.gitlab.find((f) => have.has(f));
    await mapLimit([...(co ? [co] : []), ...paths.filter(isFlowFile)], 4, fetchInto);
    for (const f of paths.filter(isMcpFile).slice(0, 50)) {
      await attempt(name, f, async () => { const s = summarizeMcp(f, redact(await raw(f))); if (s.length) repo.mcp[f] = s; });
    }
    if (duo && token && p.duo_remote_flows_enabled !== false) await collectDuo(p, repo);
    else if (duo && !token && duoFailures++ === 0) gap(snap.scope, 'GitLab Duo agents and flows', 'Requires a token.');
    for (const t of arr(repo.duo?.triggers)) if (t.configPath && repo.files[t.configPath] == null) await tryFetch(t.configPath);

    repo.variables = await attempt(name, 'project CI/CD variables', async () => (await api.list(`${base}/variables`)).items.map(varMeta));
    let found = [];
    try { found = findAgentJobs(snap, repo).found; } catch { /* analyzer reports it */ }
    const duoPaths = uniq([...paths.filter(isFlowFile), ...arr(repo.duo?.triggers).map((t) => t.configPath).filter(Boolean)]);
    const hasDuo = duoPaths.length || arr(repo.duo?.triggers).length || arr(repo.duo?.configured).length;
    if (!found.length && !hasDuo) return repo;

    for (const f of [...(found.length && !external ? [repo.ciPath] : []), ...duoPaths]) {
      await attempt(name, `last editor of ${f}`, async () => {
        const commits = await api.get(`${base}/repository/commits?path=${E(f)}&ref_name=${ref}&per_page=5`);
        const c = commits.find((x) => x.author_name && !/bot|renovate|semantic-release/i.test(x.author_name));
        if (c) repo.editors[f] = c.author_name;
      });
    }
    if (found.length) {
      const list = (what, ep, map) => attempt(name, what, async () => (await api.list(`${base}/${ep}`)).items.map(map));
      [repo.protectedBranches, repo.protectedTags, repo.accessTokens, repo.history] = await Promise.all([
        list('protected branches', 'protected_branches', (b) => b.name),
        list('protected tags', 'protected_tags', (b) => b.name),
        list('project access tokens', 'access_tokens?state=active', tokMeta),
        history(p),
      ]);
      if (found.some((j) => j.env)) repo.protectedEnvironments = await api.list(`${base}/protected_environments`).then((r) => r.items.map((e) => e.name), () => null);
      // Keep only the agent jobs' runs.
      repo.history.runs = repo.history.runs.filter((r) => found.some((j) => r.job === j.name || r.job.startsWith(`${j.name}: [`) || r.job.startsWith(`${j.name} `)));
    }
    const accounts = new Map();
    for (const x of [...arr(repo.duo?.triggers).map((t) => [t.user, t.accountId]), ...arr(repo.duo?.configured).map((c) => [c.serviceAccount, c.accountId])]) if (x[0] && x[1]) accounts.set(x[0], String(x[1]).split('/').pop());
    for (const [u, id] of accounts) {
      const m = await attempt(name, `role of @${u}`, () => api.get(`${base}/members/all/${id}`));
      if (m) repo.members[u] = m.access_level;
    }
    return repo;
  });
  if (duoFailures > 1) snap.gaps.find((g) => g.what === 'GitLab Duo agents and flows').reason += `; ${duoFailures} projects affected`;
  log(`gitlab: ${api.requests} API requests`);
  return snap;
}
