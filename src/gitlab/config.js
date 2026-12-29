/** Minimal GitLab CI resolution: includes, extends, !reference, rules. */
import { GITLAB_TEMPLATES } from '../catalog.js';
import { arr, globToRegex, isObj, parseYaml, str, uniq } from '../util.js';

const RESERVED = new Set(['default', 'include', 'stages', 'variables', 'workflow', 'image', 'services', 'cache', 'before_script', 'after_script', 'spec', 'types']);

export function merge(a, b) {
  if (!isObj(a) || !isObj(b)) return b === undefined ? a : b;
  const out = { ...a };
  for (const [k, v] of Object.entries(b)) out[k] = merge(a[k], v);
  return out;
}

export function includesOf(doc) {
  return arr(doc?.include).flatMap((inc) => {
    if (typeof inc === 'string') return [/^https?:/.test(inc) ? { remote: inc } : { local: inc.replace(/^\//, '') }];
    if (!isObj(inc)) return [];
    if (inc.local) return [{ local: str(inc.local).replace(/^\//, '') }];
    if (inc.project) return arr(inc.file).map((f) => ({ project: str(inc.project), file: str(f).replace(/^\//, ''), ref: inc.ref }));
    return [inc];
  });
}

/** Key under which a file fetched from another project is stored. */
export const remoteKey = (inc) => `${inc.project}//${inc.file}@${inc.ref || 'HEAD'}`;

export const templateFor = (inc) => GITLAB_TEMPLATES.find((t) => t.project === inc.project && t.files.includes(inc.file));

/** Resolve local includes from `files`. Returns the merged doc and the includes left unresolved. */
export function loadConfig(path, files) {
  const unresolved = [];
  const seen = new Set();
  const load = (p, depth, home = null) => {
    if (seen.has(p) || depth > 20) return {};
    seen.add(p);
    const doc = parseYaml(files[p]);
    if (!isObj(doc)) return {};
    let acc = {};
    for (const inc of includesOf(doc)) {
      if (inc.local) {
        // A local include inside a file from another project refers to that project.
        const key = (f) => (home ? `${home.project}//${f}@${home.ref}` : f);
        const matches = inc.local.includes('*') ? Object.keys(files).filter((f) => globToRegex(key(inc.local)).test(f)).sort() : files[key(inc.local)] != null ? [key(inc.local)] : [];
        if (!matches.length) unresolved.push(inc);
        for (const m of matches) acc = merge(acc, load(m, depth + 1, home));
      } else if (inc.project && files[remoteKey(inc)] != null) acc = merge(acc, load(remoteKey(inc), depth + 1, { project: inc.project, ref: inc.ref || 'HEAD' }));
      else unresolved.push(inc);
    }
    const { include, ...rest } = doc;
    return merge(acc, rest);
  };
  return { doc: load(path, 0), unresolved, loaded: [...seen] };
}

function deref(v, doc, depth = 0) {
  if (depth > 10) return v;
  if (Array.isArray(v)) {
    if (v.length >= 2 && v.every((x) => typeof x === 'string') && v[0].startsWith('.') && isObj(doc[v[0]])) {
      const target = v.reduce((o, k) => (isObj(o) ? o[k] : undefined), doc);
      if (target !== undefined) return deref(target, doc, depth + 1);
    }
    return v.map((x) => deref(x, doc, depth + 1));
  }
  if (isObj(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, deref(x, doc, depth + 1)]));
  return v;
}

function extend(name, doc, depth = 0) {
  const job = doc[name];
  if (!isObj(job) || depth > 11) return {};
  let acc = {};
  for (const parent of arr(job.extends)) acc = merge(acc, extend(parent, doc, depth + 1));
  return merge(acc, job);
}

export const scriptText = (v) => arr(v).flat(Infinity).map(str).join('\n');
export const imageOf = (i) => (isObj(i) ? str(i.name) : str(i));
export const varValues = (vars) => Object.fromEntries(Object.entries(isObj(vars) ? vars : {}).map(([k, v]) => [k, isObj(v) ? str(v.value) : str(v)]));

export function jobsOf(doc) {
  const defaults = { ...(isObj(doc.default) ? doc.default : {}) };
  for (const k of ['image', 'services', 'before_script', 'after_script']) if (doc[k] != null && defaults[k] == null) defaults[k] = doc[k];
  return Object.keys(doc).filter((k) => !RESERVED.has(k) && !k.startsWith('.') && isObj(doc[k])).map((name) => {
    const job = deref(extend(name, doc), doc);
    const inh = job.inherit?.default;
    const d = inh === false ? {} : Array.isArray(inh) ? Object.fromEntries(Object.entries(defaults).filter(([k]) => inh.includes(k))) : defaults;
    const full = { ...d, ...job };
    const gi = job.inherit?.variables;
    const g = gi === false ? {} : varValues(doc.variables);
    if (Array.isArray(gi)) for (const k of Object.keys(g)) if (!gi.includes(k)) delete g[k];
    return {
      name, job: full,
      script: [full.before_script, full.script, full.after_script].map(scriptText).join('\n'),
      image: imageOf(full.image),
      vars: { ...g, ...varValues(full.variables) },
      env: isObj(full.environment) ? str(full.environment.name) : str(full.environment),
    };
  });
}

export const SOURCES = ['push', 'web', 'api', 'trigger', 'schedule', 'merge_request_event', 'pipeline', 'parent_pipeline'];

/** Three-valued evaluation of a rules:if expression over CI_PIPELINE_SOURCE. Returns true/false/null. */
function evalExpr(expr, source) {
  const tokens = str(expr).match(/\$\{?\w+\}?|"[^"]*"|'[^']*'|\/(?:\\.|[^/])+\/[a-z]*|==|!=|=~|!~|&&|\|\||\(|\)|null/g) || [];
  let i = 0;
  const val = (t) => {
    if (t == null) return { unknown: true };
    if (t === 'null') return { v: null };
    if (/^["']/.test(t)) return { v: t.slice(1, -1) };
    if (t.startsWith('/')) return { re: t };
    if (/^\$\{?CI_PIPELINE_SOURCE\}?$/.test(t)) return { v: source };
    return { unknown: true };
  };
  const atom = () => {
    if (tokens[i] === '(') { i++; const r = or(); i++; return r; }
    const a = val(tokens[i++]);
    const op = tokens[i];
    if (!['==', '!=', '=~', '!~'].includes(op)) return a.unknown ? null : Boolean(a.v);
    i++;
    const b = val(tokens[i++]);
    if (a.unknown || b.unknown) return null;
    if (op === '==') return a.v === b.v;
    if (op === '!=') return a.v !== b.v;
    if (!b.re) return null;
    try {
      const m = /^\/(.*)\/([a-z]*)$/.exec(b.re);
      const r = new RegExp(m[1], m[2].includes('i') ? 'i' : '').test(a.v ?? '');
      return op === '=~' ? r : !r;
    } catch { return null; }
  };
  const and = () => { let r = atom(); while (tokens[i] === '&&') { i++; const x = atom(); r = r === false || x === false ? false : r === null || x === null ? null : true; } return r; };
  const or = () => { let r = and(); while (tokens[i] === '||') { i++; const x = and(); r = r === true || x === true ? true : r === null || x === null ? null : false; } return r; };
  return tokens.length ? or() : null;
}

function ruleAllows(rules, source) {
  for (const r of arr(rules)) {
    if (!isObj(r)) return true;
    let c = r.if == null ? true : evalExpr(r.if, source);
    if ((r.changes || r.exists) && c === true) c = null;
    const allow = r.when !== 'never';
    if (c === true) return allow;
    if (c === null && allow) return true;
  }
  return false;
}

const ONLY = { pushes: 'push', web: 'web', api: 'api', triggers: 'trigger', schedules: 'schedule', merge_requests: 'merge_request_event', pipelines: 'pipeline', external_pull_requests: 'external_pull_request_event' };
function onlyAllows(spec, source, isExcept) {
  const refs = arr(isObj(spec) ? spec.refs : spec).map(str);
  if (!refs.length) return !isExcept;
  if (isExcept) return refs.some((r) => ONLY[r] === source) && !(isObj(spec) && (spec.variables || spec.changes));
  return refs.some((r) => (ONLY[r] ? ONLY[r] === source : source !== 'merge_request_event'));
}

/** Pipeline sources that can create this job. Conditions we cannot evaluate count as possible. */
export function sourcesFor(job, workflow) {
  return uniq(SOURCES.filter((s) => {
    if (workflow?.rules && !ruleAllows(workflow.rules, s)) return false;
    if (job.when === 'never') return false;
    if (job.rules) return ruleAllows(job.rules, s);
    if (job.only && !onlyAllows(job.only, s, false)) return false;
    if (!job.only && s === 'merge_request_event') return false; // GitLab default: branches and tags
    if (job.except && onlyAllows(job.except, s, true)) return false;
    return true;
  }));
}

export const isManual = (job) => job.when === 'manual' || (arr(job.rules).length > 0 && arr(job.rules).filter((r) => r?.when !== 'never').every((r) => r?.when === 'manual'));
