/** Infers which GITHUB_TOKEN write permissions a workflow step can use. */
import { shellCommands } from '../catalog.js';
import { isObj, str } from '../util.js';

export const SCOPES = ['actions', 'attestations', 'checks', 'contents', 'deployments', 'discussions', 'id-token', 'issues', 'packages', 'pages', 'pull-requests', 'security-events', 'statuses'];
export const WRITE_ONLY = new Set(['id-token', 'copilot-requests']);
const ALL = '*';

// [pattern, definite scopes, possible scopes]
const ACTIONS = [
  [/^actions\/(checkout|cache|setup-[\w-]+|upload-artifact|download-artifact)(\/|$)/, [], []],
  [/^actions\/labeler$/, ['pull-requests'], []],
  [/^(pnpm\/action-setup|oven-sh\/setup-bun|astral-sh\/setup-uv|dtolnay\/rust-toolchain|swatinem\/rust-cache|ruby\/setup-ruby|docker\/(setup-buildx-action|setup-qemu-action|metadata-action)|hashicorp\/setup-terraform|jdx\/mise-action|golangci\/golangci-lint-action|dorny\/paths-filter|tj-actions\/changed-files)$/, [], []],
  [/^peter-evans\/create-pull-request$/, ['contents', 'pull-requests'], []],
  [/^(stefanzweifel\/git-auto-commit-action|ad-m\/github-push-action|endbug\/add-and-commit|softprops\/action-gh-release|ncipollo\/release-action|googleapis\/release-please-action|google-github-actions\/release-please-action|cycjimmy\/semantic-release-action)$/, ['contents'], ['pull-requests', 'issues']],
  [/^(peter-evans\/create-or-update-comment|marocchino\/sticky-pull-request-comment|thollander\/actions-comment-pull-request|mshick\/add-pr-comment)$/, [], ['issues', 'pull-requests']],
  [/^(actions\/stale|imjohnbo\/issue-bot)$/, [], ['issues', 'pull-requests']],
  [/^actions\/deploy-pages$/, ['pages', 'id-token'], []],
  [/^actions\/upload-pages-artifact$/, [], []],
  [/^(aws-actions\/configure-aws-credentials|google-github-actions\/auth|azure\/login|hashicorp\/vault-action)$/, [], ['id-token']],
  [/^pypa\/gh-action-pypi-publish$/, [], ['id-token']],
  [/^actions\/attest/, ['attestations', 'id-token'], ['packages']],
  [/^sigstore\/cosign-installer$/, [], ['id-token']],
  [/^github\/codeql-action\/(analyze|upload-sarif)$/, ['security-events'], ['actions']],
  [/^github\/codeql-action\//, [], ['security-events']],
  [/^docker\/build-push-action$/, [], ['packages', 'attestations', 'id-token']],
  [/^docker\/login-action$/, [], ['packages']],
  [/^(peaceiris\/actions-gh-pages|jamesives\/github-pages-deploy-action)$/, ['contents'], []],
  [/^(actions\/create-github-app-token|tibdex\/github-app-token)$/, [], []],
  [/^(hmarr\/auto-approve-action|pascalgn\/automerge-action)$/, ['pull-requests'], ['contents']],
];

const COMMANDS = [
  [/\bgit\s+(?:-[cC]\s+\S+\s+)*push\b/, ['contents'], []],
  [/\bgh\s+release\s+(create|upload|edit|delete)\b/, ['contents'], []],
  [/\bgh\s+pr\s+(create|edit|review|close|reopen|ready|lock|unlock)\b/, ['pull-requests'], ['contents']],
  [/\bgh\s+pr\s+merge\b/, ['contents', 'pull-requests'], []],
  [/\bgh\s+pr\s+comment\b/, [], ['pull-requests', 'issues']],
  [/\bgh\s+issue\s+(create|edit|close|reopen|comment|delete|transfer|lock|pin)\b/, ['issues'], []],
  [/\bgh\s+label\s+(create|edit|delete|clone)\b/, [], ['issues', 'pull-requests']],
  [/\bgh\s+(workflow\s+(run|enable|disable)|run\s+(rerun|cancel|delete)|cache\s+delete)\b/, ['actions'], []],
  [/\b(docker|podman|oras|crane)\s+push\b.*ghcr\.io|\bnpm\s+publish\b.*npm\.pkg\.github\.com/, ['packages'], []],
  [/\b(semantic-release|changeset\s+publish|lerna\s+publish|goreleaser)\b/, [], ['contents', 'packages', 'id-token', 'issues', 'pull-requests']],
  [/ACTIONS_ID_TOKEN_REQUEST/, ['id-token'], []],
];

// Commands that cannot reach GitHub on their own.
const INERT = /^(echo|printf|cat|cd|export|set|unset|mkdir|cp|mv|rm|ls|pwd|touch|chmod|chown|ln|tee|grep|rg|sed|awk|cut|sort|uniq|head|tail|wc|tr|jq|yq|date|sleep|true|false|test|\[|\[\[|exit|fi|done|esac|then|else|do|tar|unzip|zip|sha256sum|base64|diff|which|env|printenv|\}|\{|\))(\s|$)/;
const SAFE_GIT = /^git\s+(config|status|diff|log|show|fetch|checkout|switch|add|commit|branch|rev-parse|clone|pull|merge-base|describe|ls-files|remote|stash|tag\s+-l)\b/;
const SAFE_GH = /^gh\s+(pr|issue|run|release|repo|workflow|label|cache)\s+(view|list|diff|checks|status|download)\b|^gh\s+search\b/;
const INSTALL = /^(npm|pnpm|yarn|bun|pip3?|pipx|uv|apt-get|apt|brew|apk|go|cargo)\s+(i|install|ci|add|get|update|tool)\b|^curl\s+[^|]*\b(install|get)\b[^|]*\|\s*(ba)?sh/;

function analyzeScript(script, usesToken) {
  const definite = new Set();
  const possible = new Set();
  let opaque = false;
  for (const line of shellCommands(script)) {
    for (const part of line.split(/&&|\|\||;/).map((p) => p.trim()).filter(Boolean)) {
      let matched = false;
      for (const [re, d, p] of COMMANDS) {
        if (re.test(part)) { matched = true; d.forEach((s) => definite.add(s)); p.forEach((s) => possible.add(s)); }
      }
      if (matched) continue;
      const cmd = part.replace(/^(?:(?:if|elif|while|until|then|do|else|!|time|sudo)\s+)+/, '').replace(/^(?:[A-Za-z_]\w*=(?:"[^"]*"|'[^']*'|\S*)\s*)+/, '').trim();
      if (/api\.github\.com|\bgh\s+api\b/.test(part)) { possible.add(ALL); continue; }
      if (!cmd || SAFE_GIT.test(cmd) || SAFE_GH.test(cmd) || INSTALL.test(cmd)) continue;
      if (INERT.test(cmd) && !/\$\((?!\s*(cat|jq|date|echo|git\s+(rev-parse|log|diff)|gh\s+\w+\s+(view|list)))/.test(cmd)) continue;
      if (usesToken) opaque = true;
    }
  }
  if (opaque) possible.add(ALL);
  return { definite, possible };
}

export const TOKEN_RE = /secrets\.GITHUB_TOKEN|github\.token/i;

/**
 * Returns { definite:Set, possible:Set } of write scopes for a non-agent step.
 * `inherited` is text from workflow/job env and checkout persistence.
 */
export function stepScopes(step, { ambientToken, persisted }) {
  const own = JSON.stringify(step);
  const usesToken = ambientToken || TOKEN_RE.test(own);
  if (step.uses) {
    const name = str(step.uses).split('@')[0].toLowerCase();
    const hit = ACTIONS.find(([re]) => re.test(name));
    if (hit) return { definite: new Set(hit[1]), possible: new Set(hit[2]) };
    // Unknown actions may use the default token even when none is passed.
    return { definite: new Set(), possible: new Set([ALL]) };
  }
  const r = analyzeScript(str(step.run), usesToken || persisted);
  // Without an explicit token, an opaque script can still push with persisted checkout credentials.
  if (!usesToken && persisted && r.possible.has(ALL)) { r.possible.delete(ALL); r.possible.add('contents'); }
  if (usesToken && /\b(curl|wget)\b/.test(str(step.run)) && /GITHUB_API_URL|GITHUB_TOKEN|GH_TOKEN/.test(own)) r.possible.add(ALL);
  return r;
}

export const mayUse = (scopes, scope) => scopes.definite.has(scope) || scopes.possible.has(scope) || scopes.possible.has(ALL);

/** Scopes implied by an explicit Claude tool allowlist. Returns null if the list is open-ended. */
export function toolScopes(tools) {
  if (!tools) return null;
  const possible = new Set();
  for (const t of tools) {
    if (/^(Read|Grep|Glob|LS|TodoWrite|WebFetch|WebSearch|NotebookRead|Task|Agent)(\(|$)/.test(t)) continue;
    if (/^(Edit|MultiEdit|Write|NotebookEdit)(\(|$)/.test(t)) { possible.add('contents'); possible.add('pull-requests'); continue; }
    const m = /^Bash\((.+)\)$/.exec(t);
    if (!m) return null;
    const cmd = m[1].replace(/[:\s]*\*$/, '').trim();
    if (!/^(gh|git)\s+\S+/.test(cmd)) return null;
    const probe = /^gh\s+\w+$/.test(cmd) ? null : cmd;
    if (!probe) return null;
    const r = analyzeScript(probe, true);
    for (const s of [...r.definite, ...r.possible]) possible.add(s);
  }
  return possible;
}

export function normalizePerms(p) {
  if (p === 'write-all') return Object.fromEntries(SCOPES.map((s) => [s, 'write']));
  if (p === 'read-all') return Object.fromEntries(SCOPES.filter((s) => !WRITE_ONLY.has(s)).map((s) => [s, 'read']));
  if (isObj(p)) return Object.fromEntries(Object.entries(p).map(([k, v]) => [k.replace(/_/g, '-'), str(v)]).filter(([, v]) => v !== 'none'));
  return null;
}

export function defaultPerms(level) {
  if (level === 'write') return Object.fromEntries(SCOPES.filter((s) => !['id-token', 'attestations'].includes(s)).map((s) => [s, 'write']));
  if (level === 'read') return { contents: 'read', packages: 'read' };
  return null;
}
