/**
 * Detection catalog. Add new agents here; the analyzers read only these tables.
 */
import { str, truthy } from './util.js';

const claude = { vendor: 'Claude Code', prompts: ['prompt', 'direct_prompt', 'override_prompt', 'custom_instructions'], config: ['claude_args', 'settings', 'allowed_tools', 'mcp_config', 'claude_env'], noDefaultToken: true };
const claudeGates = [
  { input: 'allowed_non_write_users', wildcard: '*', requires: 'github_token' },
  { input: 'allowed_bots', wildcard: '*', bots: true },
];
const opencode = { vendor: 'opencode', prompts: ['prompt'], config: [], gated: true, app: 'opencode-agent', appPerms: { contents: 'write', issues: 'write', 'pull-requests': 'write' }, appNeedsOidc: true, appEnvOptOut: 'USE_GITHUB_TOKEN' };

/**
 * GitHub Actions that run an agent.
 * gated: the action itself refuses actors without write access.
 * app: without `tokenInput`, the agent acts through this GitHub App.
 * needs: GITHUB_TOKEN permissions the action requires.
 * noDefaultToken: the agent gets GITHUB_TOKEN only if the workflow passes it.
 */
export const GITHUB_ACTIONS = {
  'anthropics/claude-code-action': {
    ...claude, noDefaultToken: false, gated: true, gates: claudeGates, app: 'claude', tokenInput: 'github_token',
    appPerms: { contents: 'write', issues: 'write', 'pull-requests': 'write' }, appNeedsOidc: true,
    forkInput: 'allow_fork_prs', extraPermsInput: 'additional_permissions', branchPrefix: 'claude/',
    oidcInputs: ['use_bedrock', 'use_vertex', 'use_foundry', 'anthropic_federation_rule_id'],
  },
  'anthropics/claude-code-action/base-action': claude,
  'anthropics/claude-code-base-action': claude,
  'anthropics/claude-code-security-review': { vendor: 'Claude Code Security Review', prompts: [], config: [], needs: { 'pull-requests': 'write' } },
  'google-github-actions/run-gemini-cli': { vendor: 'Gemini CLI', noDefaultToken: true, prompts: ['prompt'], config: ['settings', 'extensions'] },
  'google-gemini/gemini-cli-action': { vendor: 'Gemini CLI', prompts: ['prompt'], config: ['settings_json'] },
  'openai/codex-action': {
    vendor: 'Codex', noDefaultToken: true, prompts: ['prompt'], config: ['codex-args'], gated: true,
    gates: [{ input: 'allow-users', wildcard: '*' }], oidcInputs: ['github-oidc'],
  },
  'actions/ai-inference': { vendor: 'GitHub AI inference', prompts: ['prompt', 'system-prompt'], config: ['copilot-allow-tools'] },
  'factory-ai/droid-action': { vendor: 'Factory Droid', prompts: ['instructions'], config: ['droid_args', 'settings'], gated: true, gates: claudeGates.map(({ requires, ...g }) => g), app: 'factory-droid', tokenInput: 'github_token', appPerms: { contents: 'write', issues: 'write', 'pull-requests': 'write' }, appNeedsOidc: true, extraPermsInput: 'additional_permissions' },
  'sst/opencode/github': opencode,
  'anomalyco/opencode/github': opencode,
  'openhands/openhands-github-action': { vendor: 'OpenHands', prompts: ['prompt'], config: [] },
  'all-hands-ai/openhands-github-action': { vendor: 'OpenHands', prompts: ['prompt'], config: [] },
  'warpdotdev/oz-agent-action': { vendor: 'Warp Oz', prompts: ['prompt'], config: ['mcp'] },
  'qodo-ai/pr-agent': { vendor: 'PR-Agent', prompts: ['artifact_instructions'], config: [], needs: { 'pull-requests': 'write', issues: 'write' }, readsEvent: true },
  'codium-ai/pr-agent': { vendor: 'PR-Agent', prompts: ['artifact_instructions'], config: [], needs: { 'pull-requests': 'write', issues: 'write' }, readsEvent: true },
};

/** Non-interactive invocations of agent CLIs. `cmd` matches the binary; `mode` must appear in its arguments. */
export const AGENT_CLIS = [
  { vendor: 'Claude Code', cmd: 'claude|@anthropic-ai/claude-code', mode: /(?:^|\s)(?:-p|--print)(?:[\s=]|$)/ },
  { vendor: 'Codex', cmd: 'codex|@openai/codex', mode: /(?:^|\s)(?:exec|e)(?:\s|$)/ },
  { vendor: 'Cursor', cmd: 'cursor-agent', mode: /(?:^|\s)(?:-p|--print)(?:[\s=]|$)/ },
  { vendor: 'Gemini CLI', cmd: 'gemini|@google/gemini-cli', mode: /(?:^|\s)(?:-p|--prompt)(?:[\s=]|$)/ },
  { vendor: 'Aider', cmd: 'aider', mode: /(?:^|\s)(?:-m|--message|--message-file)(?:[\s=]|$)/ },
  { vendor: 'opencode', cmd: 'opencode|opencode-ai', mode: /(?:^|\s)run(?:\s|$)/ },
  { vendor: 'Copilot CLI', cmd: 'copilot|@github/copilot', mode: /(?:^|\s)(?:-p|--prompt)(?:[\s=]|$)/ },
  { vendor: 'Qwen Code', cmd: 'qwen|@qwen-code/qwen-code', mode: /(?:^|\s)(?:-p|--prompt)(?:[\s=]|$)/ },
  { vendor: 'Goose', cmd: 'goose', mode: /(?:^|\s)run(?:\s|$)/ },
  { vendor: 'Crush', cmd: 'crush', mode: /(?:^|\s)run(?:\s|$)/ },
  { vendor: 'Amp', cmd: 'amp|@sourcegraph/amp', mode: /(?:^|\s)(?:-x|--execute)(?:[\s=]|$)/ },
  { vendor: 'OpenHands', cmd: 'openhands', mode: /(?:^|\s)--headless(?:\s|$)/ },
  { vendor: 'Continue', cmd: 'cn|@continuedev/cli', mode: /(?:^|\s)-p(?:\s|$)/ },
  { vendor: 'Factory Droid', cmd: 'droid', mode: /(?:^|\s)exec(?:\s|$)/ },
  { vendor: 'Kiro', cmd: 'kiro-cli', mode: /--no-interactive/ },
  { vendor: 'Amazon Q', cmd: 'q', mode: /^\s*chat\b.*--no-interactive/ },
  { vendor: 'PR-Agent', cmd: 'pr-agent', mode: /--pr_url/ },
];

/** Container images that ship an agent. */
export const AGENT_IMAGES = [
  { vendor: 'PR-Agent', re: /(?:^|\/)(?:codiumai|qodoai)\/pr-agent\b/ },
  { vendor: 'Aider', re: /paulgauthier\/aider/ },
  { vendor: 'opencode', re: /(?:sst|anomalyco)\/opencode/ },
  { vendor: 'OpenHands', re: /all-hands(?:-ai)?\/openhands/ },
  { vendor: 'Claude Code', re: /(?:^|[/:_-])claude(?:-code)?(?:[:@_-]|$)/ },
  { vendor: 'Codex', re: /(?:^|[/:_-])codex(?:[:@_-]|$)/ },
];

/** Installed GitHub Apps from AI vendors, by app slug. */
export const GITHUB_APPS = {
  claude: 'Claude', 'chatgpt-codex-connector': 'Codex', cursor: 'Cursor', 'devin-ai-integration': 'Devin',
  'google-labs-jules': 'Jules', coderabbitai: 'CodeRabbit', 'greptile-apps': 'Greptile', 'graphite-app': 'Graphite',
  'sourcery-ai': 'Sourcery', 'ellipsis-dev': 'Ellipsis', 'factory-droid': 'Factory', 'openhands-ai': 'OpenHands',
  'warp-factories': 'Warp', augmentcode: 'Augment Code', 'cubic-dev-ai': 'cubic', 'korbit-ai': 'Korbit',
  macroscopeapp: 'Macroscope', 'entelligence-ai-pr-reviews': 'Entelligence', 'gemini-code-assist': 'Gemini Code Assist',
  'amazon-q-developer': 'Amazon Q Developer', 'kiro-agent': 'Kiro', 'kilo-code-bot': 'Kilo Code', 'opencode-agent': 'opencode',
};

/** Shared GitLab CI templates that define agent jobs, used when the merged config is unavailable. */
export const GITLAB_TEMPLATES = [
  {
    project: 'hosstio/gitlab-pipelines',
    files: ['pipelines/agents.yaml', 'pipelines/default.yaml'],
    jobs: [
      ['claude:work', 'Claude Code', ['CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY'], ['push', 'merge_request_event'], ['AGENT_CLAUDE_GITLAB_AUTH_TOKEN', 'AGENT_GITLAB_AUTH_TOKEN', 'GITLAB_AUTH_TOKEN']],
      ['claude:review', 'Claude Code', ['CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY'], ['merge_request_event'], ['AGENT_REVIEW_GITLAB_AUTH_TOKEN', 'AGENT_CLAUDE_GITLAB_AUTH_TOKEN', 'AGENT_GITLAB_AUTH_TOKEN', 'GITLAB_AUTH_TOKEN']],
      ['claude:scheduled', 'Claude Code', ['CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY'], ['schedule'], ['AGENT_CLAUDE_GITLAB_AUTH_TOKEN', 'AGENT_GITLAB_AUTH_TOKEN', 'GITLAB_AUTH_TOKEN']],
      ['codex:work', 'Codex', ['CODEX_API_KEY', 'CODEX_ACCESS_TOKEN'], ['push', 'merge_request_event'], ['AGENT_CODEX_GITLAB_AUTH_TOKEN', 'AGENT_GITLAB_AUTH_TOKEN', 'GITLAB_AUTH_TOKEN']],
      ['codex:review', 'Codex', ['CODEX_API_KEY', 'CODEX_ACCESS_TOKEN'], ['merge_request_event'], ['AGENT_REVIEW_GITLAB_AUTH_TOKEN', 'AGENT_CODEX_GITLAB_AUTH_TOKEN', 'AGENT_GITLAB_AUTH_TOKEN', 'GITLAB_AUTH_TOKEN']],
    ],
  },
];

export const MCP_FILES = ['.mcp.json', 'mcp.json', '.cursor/mcp.json', '.vscode/mcp.json', '.gemini/settings.json', '.roo/mcp.json', '.kiro/settings/mcp.json', '.amazonq/mcp.json', '.github/copilot/mcp.json', 'opencode.json', '.codex/config.toml', '.gitlab/duo/mcp.json', '.devin/mcp_config.json', '.devin/mcp_config.local.json'];

/** User-level and managed MCP configs, relative to the home directory unless `abs` is set. */
export const MCP_USER_CONFIGS = [
  { client: 'cursor', scope: 'user', path: '.cursor/mcp.json' },
  { client: 'claude-code', scope: 'user', path: '.claude.json' },
  { client: 'codex', scope: 'user', path: '.codex/config.toml' },
  { client: 'copilot', scope: 'user', path: '.copilot/mcp-config.json' },
  { client: 'windsurf', scope: 'user', path: '.codeium/windsurf/mcp_config.json' },
  { client: 'claude-desktop', scope: 'user', path: 'Library/Application Support/Claude/claude_desktop_config.json', platform: 'darwin' },
  { client: 'vscode', scope: 'user', path: 'Library/Application Support/Code/User/mcp.json', platform: 'darwin' },
  { client: 'devin', scope: 'user', path: '.config/devin/mcp_config.json', platform: 'darwin' },
  { client: 'claude-desktop', scope: 'user', path: '.config/Claude/claude_desktop_config.json', platform: 'linux' },
  { client: 'vscode', scope: 'user', path: '.config/Code/User/mcp.json', platform: 'linux' },
  { client: 'devin', scope: 'user', path: '.config/devin/mcp_config.json', platform: 'linux' },
  { client: 'claude-desktop', scope: 'user', path: 'AppData/Roaming/Claude/claude_desktop_config.json', platform: 'win32' },
  { client: 'vscode', scope: 'user', path: 'AppData/Roaming/Code/User/mcp.json', platform: 'win32' },
  { client: 'devin', scope: 'user', path: 'AppData/Roaming/devin/mcp_config.json', platform: 'win32' },
  { client: 'claude-code', scope: 'managed', path: '/Library/Application Support/ClaudeCode/managed-mcp.json', abs: true, platform: 'darwin' },
  { client: 'claude-code', scope: 'managed', path: '/etc/claude-code/managed-mcp.json', abs: true, platform: 'linux' },
  { client: 'claude-code', scope: 'managed', path: 'C:/Program Files/ClaudeCode/managed-mcp.json', abs: true, platform: 'win32' },
];

export const MCP_PROJECT_FILES = ['.cursor/mcp.json', '.mcp.json', '.vscode/mcp.json', '.codex/config.toml', '.devin/mcp_config.json', '.devin/mcp_config.local.json'];

// ---------- matching ----------

export function findAction(uses) {
  if (typeof uses !== 'string') return null;
  const name = uses.split('@')[0].toLowerCase().replace(/\/$/, '');
  return GITHUB_ACTIONS[name] ? { name, ...GITHUB_ACTIONS[name] } : null;
}

/** Split a shell script into simple commands. */
export function shellCommands(script) {
  return str(script).replace(/\\\r?\n/g, ' ').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
}

const cliRes = AGENT_CLIS.map((c) => ({
  ...c,
  re: new RegExp(`(?:^|[\\s;&|(\`"'=/])(?:${c.cmd})(?:@[\\w.^~-]+)?["']?\\s+(.*)$`),
}));

export function findClis(script) {
  const found = [];
  for (const line of shellCommands(script)) {
    if (/^(echo|printf)\s+["']?[^|]*$/.test(line) && !/\$\(|`/.test(line)) continue;
    for (const c of cliRes) {
      const m = c.re.exec(line);
      if (m && c.mode.test(m[1]) && !found.some((f) => f.vendor === c.vendor)) found.push({ vendor: c.vendor, args: m[1], line });
    }
  }
  return found;
}

export function findImage(image) {
  const i = str(image).toLowerCase();
  return i ? AGENT_IMAGES.find((a) => a.re.test(i))?.vendor ?? null : null;
}

const UNSAFE = [
  [/--dangerously-skip-permissions/, '--dangerously-skip-permissions turns off permission checks'],
  [/--permission-mode[\s=]+["']?bypassPermissions|bypassPermissions/, 'bypassPermissions turns off permission checks'],
  [/--dangerously-bypass-approvals-and-sandbox/, '--dangerously-bypass-approvals-and-sandbox turns off the sandbox'],
  [/danger-full-access/, 'danger-full-access turns off the sandbox'],
  [/(?:^|\s)--yolo\b/, '--yolo approves every action'],
  [/(?:^|\s)--allow-all(?:-tools|-paths)?\b/, '--allow-all approves every tool'],
  [/(?:^|\s)--dangerously-allow-all\b/, '--dangerously-allow-all approves every action'],
  [/(?:^|\s)--skip-permissions-unsafe\b/, '--skip-permissions-unsafe turns off permission checks'],
  [/(?:^|\s)--trust-all-tools\b/, '--trust-all-tools approves every tool'],
  [/(?:^|[\s"',[])(?:Bash|run_shell_command|shell)(?:\(\*?\))?(?=$|[\s"',\]])/, 'unrestricted shell access is allowed'],
  [/(?:Bash|run_shell_command)\((?:bash|sh|python3?|node|npx|curl|wget|env)(?:\s+-\w+)?[:\s]*\*\)/, 'an allowed tool can run arbitrary code or reach any host'],
];

export function unsafeSettings(text, { toolList = true } = {}) {
  const t = str(text);
  const hits = UNSAFE.filter(([re], i) => (toolList || i < UNSAFE.length - 2) && re.test(t)).map(([, msg]) => msg);
  if (!toolList) {
    const tools = claudeAllowedTools(t);
    if (tools) hits.push(...unsafeSettings(tools.join(' ')));
  }
  return [...new Set(hits)];
}

export function unsafeInputs(inputs = {}) {
  const out = [];
  for (const k of ['claude_args', 'settings', 'settings_json', 'allowed_tools', 'codex-args', 'droid_args', 'copilot-allow-tools', 'sandbox', 'permission-profile']) {
    if (inputs[k] != null) {
      let v = str(inputs[k]);
      // Only the allow side of settings matters.
      v = v.replace(/"(?:deny|exclude|disallowed|core)"\s*:\s*\[[^\]]*\]/g, '').replace(/--disallowed[-_]?[Tt]ools[\s=]+("[^"]*"|'[^']*'|\S+)/g, '');
      const allowed = /"allowed"\s*:\s*\[([^\]]*)\]/.exec(v);
      if (allowed) out.push(...unsafeSettings(allowed[1]));
      out.push(...unsafeSettings(v, { toolList: ['allowed_tools', 'copilot-allow-tools'].includes(k) }));
    }
  }
  if (str(inputs['safety-strategy']).trim() === 'unsafe') out.push('safety-strategy: unsafe runs the agent with the runner user\'s privileges');
  if (str(inputs.restrict_untrusted_prs).trim() === 'false') out.push('restrict_untrusted_prs: false lets the agent run code from untrusted pull requests');
  return [...new Set(out)];
}

/** Tool rules explicitly allowed for Claude, or null when none are declared. */
export function claudeAllowedTools(text, legacy) {
  const rules = [];
  const t = str(text);
  for (const m of t.matchAll(/--allowed[-_]?[Tt]ools[\s=]+("[^"]*"|'[^']*'|\S+)/g)) rules.push(m[1].replace(/^["']|["']$/g, ''));
  const allow = /"allow"\s*:\s*\[([^\]]*)\]/.exec(t);
  if (allow) rules.push(...[...allow[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]));
  if (legacy) rules.push(str(legacy));
  const list = rules.flatMap((r) => r.match(/[^\s,(]+(?:\([^)]*\))?/g) || []);
  return list.length ? list : null;
}

export const flagSet = (inputs, names = []) => names.some((n) => inputs[n] != null && str(inputs[n]) !== '' && (truthy(inputs[n]) || !/^(false|0|no)$/i.test(str(inputs[n]))));
