import { GITHUB_ACTIONS, MCP_FILES } from '../catalog.js';
import { uniq } from '../util.js';

const actionNeedles = uniq(Object.keys(GITHUB_ACTIONS).map((k) => k.split('/').slice(0, 2).join('/')));

/** REST `/search/code` allows at most five AND/OR/NOT operators and rejects parenthesized groups. */
const MAX_OR_TERMS = 4;

export function qualifySearch(query, { org, user } = {}) {
  const parts = [];
  if (org && !/\borg:/.test(query)) parts.push(`org:${org}`);
  if (user && !/\buser:/.test(query) && !/\borg:/.test(query)) parts.push(`user:${user}`);
  parts.push(query.trim());
  return parts.filter(Boolean).join(' ');
}

function quoteTerm(t) {
  return /[/\s.]/.test(t) ? `"${t}"` : t;
}

/** Split terms into REST-legal OR queries. No parentheses. */
export function orQueries(terms, { prefix = '', field } = {}) {
  const out = [];
  for (let i = 0; i < terms.length; i += MAX_OR_TERMS) {
    const slice = terms.slice(i, i + MAX_OR_TERMS).map((t) => (field ? `${field}:${t}` : quoteTerm(t)));
    const body = slice.join(' OR ');
    out.push([prefix, body].filter(Boolean).join(' '));
  }
  return out;
}

/** Code-search queries that find CI agents or committed MCP configs. */
export function findQueries({ org, user, find = ['agents', 'mcp'] } = {}) {
  const kinds = new Set(find);
  const q = [];
  if (kinds.has('agents') || kinds.has('all')) {
    for (const body of orQueries(actionNeedles, { prefix: 'path:.github/workflows' })) {
      q.push(qualifySearch(body, { org, user }));
    }
  }
  if (kinds.has('mcp') || kinds.has('all')) {
    const files = uniq(MCP_FILES.filter((f) => /mcp|opencode|\.toml$/.test(f)).map((f) => f.split('/').pop()));
    for (const body of orQueries(files, { field: 'filename' })) {
      q.push(qualifySearch(body, { org, user }));
    }
  }
  return uniq(q);
}

/**
 * Run GitHub code search and return unique repository full names.
 * Code search requires a token. Results are public when the token cannot see private hits.
 * Returns { names, failed } so callers can fall back to listing when every query is rejected.
 */
export async function searchGithubRepos(api, queries, { maxRepos = 500, gap, log = () => {} } = {}) {
  const names = [];
  const seen = new Set();
  let failed = 0;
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
          return { names, failed };
        }
      }
      if (r.truncated) gap?.('search', q, 'Code search was truncated; some matching repositories may be missing.');
    } catch (e) {
      failed++;
      gap?.('search', q, e);
    }
  }
  if (!names.length && !failed) {
    gap?.('search', 'repositories', 'Code search returned no repositories. The token needs code search access, and the query must match committed files.');
  }
  return { names, failed };
}
