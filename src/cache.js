import fs from 'node:fs/promises';
import path from 'node:path';

/** Small file cache for immutable API responses. Cache failures never fail a review. */
export function fileCache(dir) {
  if (!dir) return null;
  const file = (k) => path.join(dir, `${k.replace(/[^\w.-]/g, '_')}.json`);
  return {
    async get(k) { try { return JSON.parse(await fs.readFile(file(k), 'utf8')); } catch { return null; } },
    async set(k, v) { try { await fs.mkdir(dir, { recursive: true }); await fs.writeFile(file(k), JSON.stringify(v)); } catch { /* best effort */ } },
  };
}
