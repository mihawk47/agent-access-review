/**
 * Read-only HTTP client. GET is always allowed; POST is allowed only for GraphQL queries.
 * Credentials are never sent to another origin.
 */
export class HttpError extends Error {
  constructor(status, url, message) {
    super(`${status ? `HTTP ${status}` : 'request failed'}${message ? `: ${message}` : ''}`);
    this.status = status;
    this.url = url;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function createClient({ baseUrl, headers = {}, fetchImpl = fetch, retries = 3, maxWaitMs = 65000 }) {
  const base = baseUrl.replace(/\/+$/, '');
  const origin = new URL(base).origin;
  let requests = 0;

  async function request(path, { method = 'GET', body, accept, raw = false } = {}) {
    if (method !== 'GET') {
      const q = String(body?.query ?? '').trim();
      if (method !== 'POST' || !/^(query\b|\{)/.test(q) || /\bmutation\b/.test(q)) {
        throw new Error('Refusing a non-read request');
      }
    }
    const url = /^https?:\/\//.test(path) ? path : base + path;
    if (new URL(url).origin !== origin) throw new Error(`Refusing to send credentials to ${new URL(url).origin}`);
    for (let attempt = 0; ; attempt++) {
      let res;
      try {
        requests++;
        res = await fetchImpl(url, {
          method,
          headers: { 'user-agent': 'agent-access-review', ...headers, ...(accept ? { accept } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
          body: body ? JSON.stringify(body) : undefined,
          signal: AbortSignal.timeout(60000),
        });
      } catch (e) {
        if (attempt < retries) { await sleep(500 * 2 ** attempt); continue; }
        throw new HttpError(0, url, e.message);
      }
      if (res.ok) {
        const text = await res.text();
        return { data: raw ? text : text ? JSON.parse(text) : null, headers: res.headers };
      }
      const text = await res.text().catch(() => '');
      const limited = res.status === 429 || (res.status === 403 && (res.headers.get('x-ratelimit-remaining') === '0' || res.headers.get('retry-after') || /rate limit/i.test(text)));
      if ((limited || res.status >= 500) && attempt < retries) {
        const ra = Number(res.headers.get('retry-after'));
        const reset = Number(res.headers.get('x-ratelimit-reset') || res.headers.get('ratelimit-reset'));
        let wait = ra ? ra * 1000 : limited && reset ? reset * 1000 - Date.now() + 1000 : 1000 * 2 ** attempt;
        wait = Math.max(wait, 0);
        if (wait <= maxWaitMs) { await sleep(wait); continue; }
      }
      let msg = '';
      try { const j = JSON.parse(text); msg = typeof j.message === 'string' ? j.message : j.error || ''; } catch { /* not json */ }
      throw new HttpError(res.status, url, limited ? 'rate limited' : String(msg).slice(0, 160));
    }
  }

  const nextLink = (h) => /<([^>]+)>;\s*rel="next"/.exec(h.get('link') || '')?.[1];

  return {
    base,
    get requests() { return requests; },
    get: async (path, opts) => (await request(path, opts)).data,
    text: async (path, opts) => (await request(path, { ...opts, raw: true })).data,
    async graphql(url, query, variables) {
      const { data } = await request(url, { method: 'POST', body: { query, variables } });
      if (data.errors?.length && !Object.values(data.data || {}).some((v) => v != null)) {
        throw new HttpError(200, url, String(data.errors[0].message).slice(0, 200));
      }
      return data;
    },
    /** Follow Link pagination. Returns { items, truncated }. `stop(item)` ends paging early. */
    async list(path, { key, max = 1000, stop, keep, maxPages = Infinity } = {}) {
      let url = path + (path.includes('?') ? '&' : '?') + 'per_page=100';
      const items = [];
      for (let n = 1; url; n++) {
        const { data, headers } = await request(url);
        const page = key ? data?.[key] : data;
        if (!Array.isArray(page)) throw new HttpError(200, url, 'unexpected response shape');
        for (const it of page) {
          if (stop?.(it)) return { items, truncated: false };
          if (keep && !keep(it)) continue;
          if (items.length >= max) return { items, truncated: true };
          items.push(it);
        }
        url = nextLink(headers);
        if (url && (items.length >= max || n >= maxPages)) return { items, truncated: true };
      }
      return { items, truncated: false };
    },
  };
}
