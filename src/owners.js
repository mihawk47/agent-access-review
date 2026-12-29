import { globToRegex, uniq } from './util.js';

export const CODEOWNERS_PATHS = {
  github: ['.github/CODEOWNERS', 'CODEOWNERS', 'docs/CODEOWNERS'],
  gitlab: ['CODEOWNERS', 'docs/CODEOWNERS', '.gitlab/CODEOWNERS'],
  bitbucket: ['CODEOWNERS', '.bitbucket/CODEOWNERS'],
  azure: ['CODEOWNERS', 'docs/CODEOWNERS', '.azuredevops/CODEOWNERS'],
};

function matcher(pattern) {
  let p = pattern.replace(/\\ /g, ' ');
  if (p === '*' || p === '**' || p === '/**') return () => true;
  const dirOnly = p.endsWith('/');
  p = p.replace(/\/+$/, '');
  const anchored = p.startsWith('/') || p.includes('/');
  p = p.replace(/^\//, '');
  const body = globToRegex(p).source.slice(1, -1);
  const re = new RegExp(`^${anchored ? '' : '(?:.*/)?'}${body}${dirOnly ? '/.*' : '(?:/.*)?'}$`);
  return (path) => re.test(path);
}

/** Owners for a path. Last match wins; GitLab evaluates each [Section] independently. */
export function codeownersFor(text, path, platform = 'github') {
  if (!text || !path) return [];
  const sections = new Map([['', { defaults: [], owners: [] }]]);
  let cur = sections.get('');
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/(^|\s)#.*$/, '').trim();
    if (!line) continue;
    const sec = platform === 'gitlab' && /^\^?\[([^\]]+)\](?:\[\d+\])?\s*(.*)$/.exec(line);
    if (sec) {
      const key = sec[1].toLowerCase();
      if (!sections.has(key)) sections.set(key, { defaults: [], owners: [] });
      cur = sections.get(key);
      if (sec[2]) cur.defaults = sec[2].split(/\s+/);
      continue;
    }
    const [pattern, ...owners] = line.split(/(?<!\\)\s+/);
    if (pattern.startsWith('!')) continue;
    if (matcher(pattern)(path)) cur.owners = owners.length ? owners : cur.defaults;
  }
  return uniq([...sections.values()].flatMap((s) => s.owners));
}

const isBot = (who) => /\[bot\]$|^(project|group)_\d+_bot|^service_account_|dependabot|renovate/i.test(who);

export function resolveOwner(repo, path, platform) {
  const co = CODEOWNERS_PATHS[platform].map((p) => repo.files?.[p]).find(Boolean);
  const owners = codeownersFor(co, path, platform);
  if (owners.length) return { owners, source: 'codeowners' };
  const editor = repo.editors?.[path];
  if (editor && !isBot(editor)) return { owners: [editor], source: 'last-editor' };
  return { owners: [], source: null };
}
