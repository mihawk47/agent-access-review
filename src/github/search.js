import { GITHUB_ACTIONS, MCP_FILES } from '../catalog.js';
import { uniq } from '../util.js';

const actionNeedles = uniq(Object.keys(GITHUB_ACTIONS).map((k) => k.split('/').slice(0, 2).join('/')));

export function qualifySearch(query, { org, user, publicOnly } = {}) {
  const parts = [];
  if (org && !/\borg:/.test(query)) parts.push(`org:${org}`);
  if (user && !/\buser:/.test(query) && !/\borg:/.test(query)) parts.push(`user:${user}`);
  if (publicOnly && !/\bis:public\b/.test(query)) parts.push('is:public');
  parts.push(query.trim());
  return parts.filter(Boolean).join(' ');
}

function orGroup(terms, field) {
  const inner = terms.map((t) => (/\s/.test(t) ? `"${t}"` : t)).join(' OR ');
  return terms.length === 1 ? `${field ? `${field}:` : ''}${inner}` : `${field ? `${field}:` : ''}(${inner})`;
}

/** Code-search queries that find CI agents or committed MCP configs. */
export function findQueries({ org, user, find = ['agents', 'mcp'], publicOnly = false } = {}) {
  const kinds = new Set(find);
  const q = [];
  if (kinds.has('agents') || kinds.has('all')) {
    q.push(qualifySearch(`path:.github/workflows ${orGroup(actionNeedles)}`, { org, user, publicOnly }));
  }
  if (kinds.has('mcp') || kinds.has('all')) {
    const files = uniq(MCP_FILES.filter((f) => /mcp|opencode|\.toml$/.test(f)).map((f) => f.split('/').pop()));
    q.push(qualifySearch(files.map((f) => `filename:${f}`).join(' OR '), { org, user, publicOnly }));
  }
  return uniq(q);
}

/**
 * Run GitHub code search and return unique repository full names.
 * Code search requires a token. Results are public when the token cannot see private hits.
 */
export async function searchGithubRepos(api, queries, { maxRepos = 500, gap, log = () => {} } = {}) {
  const names = [];
  const seen = new Set();
  for (const q of queries) {
    log(`github search: ${q}`);
    try {
      const r = await api.list(`/search/code?q=${encodeURIComponent(q)}`, { key: 'items', max: Math.max(1, maxRepos - names.length), maxPages: 10 });
      for (const it of r.items) {
        const full = it.repository?.full_name;
        if (!full || seen.has(full)) continue;
        seen.add(full);
        names.push(full);
        if (names.length >= maxRepos) {
          gap?.('search', 'repositories', `Stopped after ${maxRepos} repositories (raise --max-repos).`);
          return names;
        }
      }
      if (r.truncated) gap?.('search', q, 'Code search was truncated; some matching repositories may be missing.');
    } catch (e) {
      gap?.('search', q, e);
    }
  }
  if (!names.length) gap?.('search', 'repositories', 'Code search returned no repositories. The token needs code search access, and the query must match committed files.');
  return names;
}
