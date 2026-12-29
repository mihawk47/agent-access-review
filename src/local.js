import fs from 'node:fs';
import path from 'node:path';
import { isAzureCi } from './azure/analyze.js';
import { isBitbucketCi } from './bitbucket/analyze.js';
import { isWorkflow, localRefs } from './github/analyze.js';
import { isFlowFile } from './gitlab/analyze.js';
import { includesOf } from './gitlab/config.js';
import { isMcpFile, summarizeMcp } from './mcp.js';
import { CODEOWNERS_PATHS } from './owners.js';
import { globToRegex, parseYaml, redact } from './util.js';

const SKIP = new Set(['.git', 'node_modules', 'vendor', 'dist', 'build', '.venv', 'venv', 'target']);

function walk(root, rel = '', out = [], depth = 0) {
  if (depth > 8 || out.length > 50000) return out;
  for (const e of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
    const p = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) { if (!SKIP.has(e.name)) walk(root, p, out, depth + 1); }
    else if (e.isFile()) out.push(p);
  }
  return out;
}

/** Build snapshots from a checkout on disk. No network access. */
export function scanLocal(dir, { platform, visibility } = {}) {
  const root = path.resolve(dir);
  const files = walk(root);
  const have = new Set(files);
  const read = (f) => redact(fs.readFileSync(path.join(root, f), 'utf8'));
  const name = path.basename(root);
  const platforms = platform ? [platform] : [files.some(isWorkflow) && 'github', (have.has('.gitlab-ci.yml') || files.some(isFlowFile)) && 'gitlab', files.some(isBitbucketCi) && 'bitbucket', files.some(isAzureCi) && 'azure'].filter(Boolean);
  if (!platforms.length) platforms.push('github');

  return platforms.map((pl, idx) => {
    const repo = { name, files: {}, mcp: {}, editors: {}, defaultBranch: 'HEAD' };
    const gaps = [{ scope: name, what: 'run history and platform settings', reason: 'Local scan reads files only.' }];
    const add = (f) => { if (have.has(f)) repo.files[f] = read(f); };
    const co = CODEOWNERS_PATHS[pl].find((f) => have.has(f));
    if (co) add(co);
    if (idx === 0) {
      for (const f of files.filter(isMcpFile)) {
        try { const s = summarizeMcp(f, read(f)); if (s.length) repo.mcp[f] = s; } catch (e) { gaps.push({ scope: name, what: f, reason: e.message }); }
      }
    }
    if (pl === 'github') {
      repo.public = visibility ? visibility === 'public' : null;
      for (const f of files.filter(isWorkflow)) {
        add(f);
        for (const d of localRefs(repo.files[f])) { add(`${d}/action.yml`); add(`${d}/action.yaml`); }
        if (f.endsWith('.lock.yml')) add(f.replace(/\.lock\.yml$/, '.md'));
        for (const m of String(repo.files[f] || '').matchAll(/uses:\s*["']?\.\/([^\s"'#]+\.ya?ml)/g)) add(m[1]);
      }
    } else if (pl === 'bitbucket') {
      repo.private = visibility ? visibility !== 'public' : null;
      add('bitbucket-pipelines.yml');
      gaps.push({ scope: name, what: 'workspace, repository, and deployment variables', reason: 'Local scan reads files only.' });
    } else if (pl === 'azure') {
      repo.visibility = visibility || null;
      repo.project = name;
      repo.variableGroups = [];
      repo.serviceConnections = [];
      repo.policies = null;
      for (const f of files.filter(isAzureCi)) add(f);
      for (const text of Object.values(repo.files)) {
        for (const m of String(text).matchAll(/template:\s*([^\s#]+)/g)) add(m[1].replace(/^\.\//, ''));
      }
      gaps.push({ scope: name, what: 'variable groups, service connections, and branch policies', reason: 'Local scan reads files only.' });
    } else {
      repo.visibility = visibility || null;
      repo.ciPath = '.gitlab-ci.yml';
      const queue = ['.gitlab-ci.yml'];
      while (queue.length) {
        const f = queue.shift();
        if (!have.has(f) || repo.files[f] != null) continue;
        add(f);
        try {
          for (const i of includesOf(parseYaml(repo.files[f]))) {
            if (i.local) queue.push(...files.filter((x) => (i.local.includes('*') ? globToRegex(i.local).test(x) : x === i.local)));
            else gaps.push({ scope: name, what: 'CI include', reason: `Not resolved locally: ${JSON.stringify(i)}` });
          }
        } catch { /* analyzer reports it */ }
      }
      const text = Object.values(repo.files).join('\n');
      files.filter((f) => isFlowFile(f) || (f.endsWith('.sh') && text.includes(f))).forEach(add);
    }
    return { schemaVersion: 1, platform: pl, scope: name, mode: 'local', collectedAt: new Date().toISOString(), windowDays: 90, org: {}, repos: [repo], gaps };
  });
}

