import fs from 'node:fs';
import { arr, isObj, parseYaml, str } from './util.js';

const norm = (v) => str(v).trim().replace(/\s+/g, ' ').toLowerCase();

function targetsOf(entry) {
  return [...arr(entry.targets), entry.target].map((t) => str(t).trim()).filter(Boolean);
}

/** Load an approved MCP catalog. Each entry needs a name. Targets are optional. */
export function loadCatalog(file) {
  const doc = parseYaml(fs.readFileSync(file, 'utf8'));
  if (!isObj(doc) || !Array.isArray(doc.servers)) throw new Error('MCP catalog must contain a servers list');
  const servers = doc.servers.map((entry, i) => {
    if (!isObj(entry) || !str(entry.name).trim()) throw new Error(`MCP catalog servers[${i}] needs a name`);
    return { name: str(entry.name).trim(), owner: str(entry.owner).trim() || null, targets: targetsOf(entry) };
  });
  return { path: file, servers };
}

/** Match a discovered server to the catalog by name, and by target when the entry lists targets. */
export function matchCatalog(server, catalog) {
  const name = norm(server.name);
  const target = norm(server.target);
  const named = catalog.servers.filter((e) => norm(e.name) === name);
  if (!named.length) return { approved: false, owner: null, reason: `MCP server "${server.name}" is not in the approved catalog.` };
  const open = named.find((e) => !e.targets.length);
  const hit = named.find((e) => e.targets.some((t) => norm(t) === target));
  if (hit || open) return { approved: true, owner: (hit || open).owner, reason: null };
  return { approved: false, owner: named[0].owner, reason: `MCP server "${server.name}" targets "${server.target}", which is not an approved target for that name.` };
}
