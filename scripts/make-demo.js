// Regenerates the fictional snapshots in demo/.
import fs from 'node:fs';
const now = '2026-12-01T00:00:00.000Z';
const at = (d, h = 10) => new Date(Date.parse(now) - d * 864e5 + h * 36e5).toISOString();
const plus = (t, m) => new Date(Date.parse(t) + m * 6e4).toISOString();
const y = (s) => s.replace(/^\n/, '');

function ghRuns(repo, n, event, job, steps) {
  return Array.from({ length: n }, (_, i) => {
    const t = at(2 + i * Math.floor(80 / n));
    return { id: 9000 + i, at: t, endedAt: plus(t, 8), event, conclusion: 'success', url: `https://github.com/${repo}/actions/runs/${9000 + i}`,
      jobs: [{ name: job, conclusion: 'success', steps: steps.map((s) => (typeof s === 'function' ? s(i) : { name: s, conclusion: 'success' })) }] };
  });
}

const api = 'acme/payments-api';
const triageRuns = ghRuns(api, 24, 'issues', 'triage', ['Run actions/checkout@v4', 'Triage issue', 'Add labels', (i) => ({ name: 'Open fix PR', conclusion: 'skipped' })]);
const claudeRuns = ghRuns(api, 12, 'issue_comment', 'claude', ['Run actions/checkout@v4', 'Run Claude Code']);
const web = 'acme/web';
const docsRuns = ghRuns(web, 8, 'schedule', 'update-docs', ['Run actions/checkout@v4', 'Draft docs', 'Commit docs']);
const copilotRuns = Array.from({ length: 6 }, (_, i) => { const t = at(5 + i * 11, 14); return { id: 700 + i, at: t, endedAt: plus(t, 20), event: 'dynamic', url: `https://github.com/${web}/actions/runs/${700 + i}` }; });

const github = {
  schemaVersion: 1, platform: 'github', scope: 'acme', mode: 'api', collectedAt: now, windowDays: 90,
  gaps: [{ scope: 'acme', what: 'repositories of app coderabbitai', reason: 'HTTP 403: You must authenticate with an access token authorized to a GitHub App' }],
  org: {
    defaultPermissions: 'read', copilot: { enabled: 'selected', repos: [web] },
    secrets: [{ name: 'RELEASE_BOT_TOKEN', visibility: 'all' }, { name: 'GEMINI_API_KEY', visibility: 'all' }],
    installations: [
      { id: 1, slug: 'devin-ai-integration', selection: 'all', url: 'https://github.com/organizations/acme/settings/installations/1', events: ['issues', 'pull_request', 'issue_comment'], permissions: { contents: 'write', pull_requests: 'write', issues: 'write', actions: 'read', metadata: 'read' },
        activity: { status: 'complete', events: [3, 9, 20, 41].map((d, i) => ({ id: i, actor: 'devin-ai-integration[bot]', at: at(d), event: 'pull request', scopes: ['pull-requests', 'contents'] })) } },
      { id: 2, slug: 'coderabbitai', selection: 'selected', url: 'https://github.com/organizations/acme/settings/installations/2', events: ['pull_request'], permissions: { contents: 'read', pull_requests: 'write', metadata: 'read' } },
    ],
  },
  repos: [
    {
      name: api, url: `https://github.com/${api}`, public: true, defaultBranch: 'main', defaultPermissions: 'read',
      secrets: ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'STAGING_DB_URL_SECRET'], orgSecrets: ['RELEASE_BOT_TOKEN', 'GEMINI_API_KEY'], environments: {},
      editors: { '.github/workflows/claude.yml': '@priya-n' },
      files: {
        '.github/CODEOWNERS': '.github/workflows/triage.yml @acme/payments-platform\nsrc/ @acme/payments\n',
        '.github/workflows/triage.yml': y(`
name: Issue triage
on:
  issues:
    types: [opened]
jobs:
  triage:
    runs-on: ubuntu-latest
    permissions:
      contents: write
      issues: write
      pull-requests: write
      packages: write
    steps:
      - uses: actions/checkout@v4
        with:
          persist-credentials: false
      - name: Triage issue
        id: ai
        uses: google-github-actions/run-gemini-cli@v0
        with:
          gemini_api_key: \${{ secrets.GEMINI_API_KEY }}
          prompt: "Pick labels for this issue: \${{ github.event.issue.title }} \${{ github.event.issue.body }}"
      - name: Add labels
        env:
          GH_TOKEN: \${{ github.token }}
          LABELS: \${{ steps.ai.outputs.summary }}
        run: gh issue edit \${{ github.event.issue.number }} --add-label "$LABELS"
      - name: Open fix PR
        if: contains(steps.ai.outputs.summary, 'autofix')
        uses: peter-evans/create-pull-request@v7
        with:
          token: \${{ secrets.RELEASE_BOT_TOKEN }}
`),
        '.github/workflows/claude.yml': y(`
name: Claude
on:
  issue_comment:
    types: [created]
jobs:
  claude:
    if: contains(github.event.comment.body, '@claude')
    runs-on: ubuntu-latest
    permissions:
      contents: read
      id-token: write
    steps:
      - uses: actions/checkout@v4
      - name: Run Claude Code
        uses: anthropics/claude-code-action@v1
        with:
          anthropic_api_key: \${{ secrets.ANTHROPIC_API_KEY }}
          claude_args: '--allowedTools "Bash(npm test:*)"'
`),
        '.github/workflows/nightly-audit.yml': y(`
name: Nightly audit
on:
  schedule:
    - cron: '0 3 * * *'
jobs:
  audit:
    runs-on: ubuntu-latest
    permissions:
      contents: write
      security-events: write
    steps:
      - uses: openai/codex-action@v1
        with:
          openai-api-key: \${{ secrets.OPENAI_API_KEY }}
          prompt: Audit dependencies
`),
        '.github/workflows/release.yml': y(`
on: workflow_dispatch
jobs:
  release:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          token: \${{ secrets.RELEASE_BOT_TOKEN }}
`),
      },
      mcp: { '.mcp.json': [
        { name: 'github', transport: 'remote', target: 'https://api.githubcopilot.com/mcp/', envVars: ['GITHUB_PAT'], embeddedCredentials: [], disabled: false },
        { name: 'postgres', transport: 'local', target: 'npx -y @modelcontextprotocol/server-postgres', envVars: [], embeddedCredentials: ['DATABASE_PASSWORD'], disabled: false },
      ] },
      history: {
        '.github/workflows/triage.yml': { status: 'complete', runs: triageRuns },
        '.github/workflows/claude.yml': { status: 'complete', runs: claudeRuns },
        '.github/workflows/nightly-audit.yml': { status: 'complete', runs: [] },
      },
      activity: { status: 'complete', events: claudeRuns.slice(0, 7).map((r, i) => ({ id: i, actor: 'claude[bot]', at: plus(r.at, 5), event: 'pull request', scopes: ['pull-requests', 'contents'] })) },
    },
    {
      name: web, url: `https://github.com/${web}`, public: false, defaultBranch: 'main', defaultPermissions: 'read',
      secrets: ['ANTHROPIC_API_KEY'], orgSecrets: ['RELEASE_BOT_TOKEN', 'GEMINI_API_KEY'], environments: {}, editors: {},
      agentSecrets: ['NPM_TOKEN'], agentOrgSecrets: [],
      files: {
        'CODEOWNERS': '* @acme/web-team\n',
        '.github/workflows/docs.yml': y(`
name: Docs refresh
on:
  schedule:
    - cron: '0 6 * * 1'
jobs:
  update-docs:
    runs-on: ubuntu-latest
    permissions:
      contents: write
      actions: write
    steps:
      - uses: actions/checkout@v4
      - name: Draft docs
        env:
          ANTHROPIC_API_KEY: \${{ secrets.ANTHROPIC_API_KEY }}
        run: claude -p "Update the docs for recent changes" --permission-mode default --allowedTools "Read,Edit"
      - name: Commit docs
        run: |
          git commit -am "docs: refresh"
          git push
`),
        '.github/workflows/copilot-setup-steps.yml': y(`
on: workflow_dispatch
jobs:
  copilot-setup-steps:
    runs-on: ubuntu-latest
    permissions:
      contents: read
    steps:
      - run: npm ci
`),
      },
      mcp: {},
      history: { '.github/workflows/docs.yml': { status: 'complete', runs: docsRuns } },
      copilotHistory: { status: 'complete', runs: copilotRuns },
      activity: { status: 'complete', events: copilotRuns.map((r, i) => ({ id: i, actor: 'Copilot', at: plus(r.at, 1), event: 'pull request', scopes: ['pull-requests', 'contents'] })) },
    },
  ],
};

const v = (key, o = {}) => ({ key, protected: false, masked: true, hidden: false, environment_scope: '*', ...o });
const glRuns = (p, job, n, event, ref) => Array.from({ length: n }, (_, i) => ({ id: 500 + i + job.length * 100, job, at: at(1 + i * 6), ref: typeof ref === 'function' ? ref(i) : ref, tag: false, event, conclusion: 'success', url: `https://gitlab.com/${p}/-/jobs/${500 + i}` }));
const bill = 'acme-labs/billing';
const infra = 'acme-labs/infra';

const gitlab = {
  schemaVersion: 1, platform: 'gitlab', scope: 'acme-labs', mode: 'api', collectedAt: now, windowDays: 90,
  gaps: [],
  org: {
    groupVariables: [{ group: 'acme-labs', variables: [v('ANTHROPIC_API_KEY'), v('GITLAB_ACCESS_TOKEN'), v('LOG_LEVEL', { masked: false })] }],
    accessTokens: [{ name: 'gitlab-access-token', scopes: ['api', 'write_repository'], accessLevel: 40, where: 'acme-labs' }],
  },
  repos: [
    {
      name: bill, url: `https://gitlab.com/${bill}`, visibility: 'public', defaultBranch: 'main', ciPath: '.gitlab-ci.yml',
      settings: { jobTokenPush: false, forkPipelinesInParent: true, protectMrPipelines: false },
      variables: [v('STRIPE_SECRET_KEY'), v('SENTRY_AUTH_TOKEN'), v('PROD_DB_PASSWORD', { protected: true })],
      protectedBranches: ['main'], protectedTags: [], accessTokens: [],
      editors: { '.gitlab-ci.yml': 'Sam Okafor' }, members: { 'ai-codex-agent-acme-labs': 30 },
      files: {
        '.gitlab-ci.yml': y(`
stages: [test, ai, deploy]

test:
  stage: test
  script:
    - npm test
    - sentry-cli releases new "$CI_COMMIT_SHA" --auth-token "$SENTRY_AUTH_TOKEN"

claude-review:
  stage: ai
  image: node:24
  rules:
    - if: '$CI_PIPELINE_SOURCE == "merge_request_event"'
    - if: '$CI_PIPELINE_SOURCE == "web"'
    - if: '$CI_PIPELINE_SOURCE == "api"'
  before_script:
    - npm install -g @anthropic-ai/claude-code @zereight/mcp-gitlab
  script:
    - claude -p "Review this MR: $CI_MERGE_REQUEST_TITLE" --dangerously-skip-permissions --allowedTools "mcp__gitlab"

deploy:
  stage: deploy
  rules:
    - if: '$CI_COMMIT_BRANCH == "main"'
  script:
    - ./deploy --db "$PROD_DB_PASSWORD" --token "$GITLAB_ACCESS_TOKEN"
`),
      },
      mcp: {},
      history: { status: 'complete', runs: glRuns(bill, 'claude-review', 11, 'merge_request_event', (i) => `refs/merge-requests/${40 + i}/head`) },
      duo: {
        available: true,
        configured: [{ id: 'c1', enabled: true, name: 'Codex Agent', type: 'THIRD_PARTY_FLOW', serviceAccount: 'ai-codex-agent-acme-labs', createdBy: '@lee-w', definition: 'injectGatewayToken: true\nimage: node:22\ncommands:\n  - codex exec "$AI_FLOW_INPUT"\nvariables:\n  - ADDITIONAL_INSTRUCTIONS\n' }],
        triggers: [{ id: 't1', description: 'Codex', events: [0, 1, 2], user: 'ai-codex-agent-acme-labs', consumerId: 'c1', active: true, history: { status: 'complete', runs: [4, 15, 33].map((d, i) => ({ id: `s${i}`, at: at(d), event: 'session' })) } }],
      },
    },
    {
      name: infra, url: `https://gitlab.com/${infra}`, visibility: 'private', defaultBranch: 'main', ciPath: '.gitlab-ci.yml',
      settings: { jobTokenPush: true, forkPipelinesInParent: false, protectMrPipelines: true },
      variables: [v('OPENAI_API_KEY'), v('VAULT_TOKEN', { protected: true })],
      protectedBranches: ['main', 'release/*'], protectedTags: [], accessTokens: [], editors: {}, members: { 'infra-helper': 40 },
      files: {
        CODEOWNERS: '[Platform] @acme-labs/platform\n*\n',
        '.gitlab-ci.yml': y(`
.codex-base:
  image: node:22
  before_script:
    - npm i -g @openai/codex

drift-report:
  extends: .codex-base
  id_tokens:
    AWS_ID_TOKEN:
      aud: https://gitlab.com
  script:
    - aws sts assume-role-with-web-identity --web-identity-token "$AWS_ID_TOKEN" --role-arn "$ROLE" --role-session-name drift
    - codex exec "Summarize terraform drift"
`),
        '.gitlab/duo/flows/runbook-helper.yaml': y(`
image: node:22-slim
commands:
  - claude -p "$AI_FLOW_INPUT" --permission-mode acceptEdits
variables:
  - ANTHROPIC_API_KEY
`),
      },
      mcp: { '.cursor/mcp.json': [{ name: 'terraform', transport: 'local', target: 'docker run -i hashicorp/terraform-mcp-server', envVars: ['TFE_TOKEN'], embeddedCredentials: [], disabled: false }] },
      history: { status: 'complete', runs: glRuns(infra, 'drift-report', 10, 'schedule', 'main') },
      duo: { available: true, configured: [], triggers: [{ id: 't2', description: 'Runbook helper', events: [7], configPath: '.gitlab/duo/flows/runbook-helper.yaml', user: 'infra-helper', active: true, history: { status: 'complete', runs: [] } }] },
    },
  ],
};
const bitbucket = {
  schemaVersion: 1, platform: 'bitbucket', scope: 'acme', mode: 'api', collectedAt: now, windowDays: 90, gaps: [],
  org: { workspaceVariables: [{ key: 'DEPLOY_TOKEN', secured: true }] },
  repos: [{
    name: 'acme/payments-api', url: 'https://bitbucket.org/acme/payments-api', private: false, defaultBranch: 'main',
    files: { 'bitbucket-pipelines.yml': y(`
definitions:
  agents:
    reviewer:
      provider: claude
pipelines:
  pull-requests:
    '**':
      - step:
          name: review
          script:
            - agent: reviewer
            - echo "$BITBUCKET_PR_TITLE"
`) },
    mcp: {}, editors: { 'bitbucket-pipelines.yml': '@amy' },
    variables: [{ key: 'ANTHROPIC_API_KEY', secured: true }], environments: {},
    history: { status: 'complete', runs: [{ id: 'bb1', at: at(3), event: 'pull-request', steps: [{ name: 'review' }] }] },
  }],
};

const azure = {
  schemaVersion: 1, platform: 'azure', scope: 'acme/payments', mode: 'api', collectedAt: now, windowDays: 90,
  gaps: [{ scope: 'acme/payments', what: 'GitHub Copilot app sessions', reason: 'Azure DevOps does not expose Copilot agent sessions. Those actions appear as the signed-in user.' }],
  org: {},
  repos: [{
    name: 'acme/payments/api', project: 'acme/payments', url: 'https://dev.azure.com/acme/payments/_git/api', visibility: 'private', defaultBranch: 'main',
    files: { 'azure-pipelines.yml': y(`
pr: ['*']
variables:
  - group: prod
steps:
  - script: claude -p "Review $(System.PullRequest.Title)" --dangerously-skip-permissions
  - task: AzureCLI@2
    inputs:
      azureSubscription: prod-sub
`) },
    mcp: {}, editors: { 'azure-pipelines.yml': 'Amy' },
    variableGroups: [{ name: 'prod', shared: true, variables: [{ name: 'ANTHROPIC_API_KEY', secret: true }, { name: 'DB_PASSWORD', secret: true }] }],
    serviceConnections: [{ name: 'prod-sub', type: 'azurerm' }],
    policies: { creatorVoteCounts: true, blockLastPusher: false, resetOnPush: false },
    history: { 'azure-pipelines.yml': { status: 'complete', runs: [{ id: 4, at: at(6), event: 'pull-request' }] } },
  }],
};

fs.writeFileSync(new URL('../demo/github.json', import.meta.url), JSON.stringify(github, null, 1) + '\n');
fs.writeFileSync(new URL('../demo/gitlab.json', import.meta.url), JSON.stringify(gitlab, null, 1) + '\n');
fs.writeFileSync(new URL('../demo/bitbucket.json', import.meta.url), JSON.stringify(bitbucket, null, 1) + '\n');
fs.writeFileSync(new URL('../demo/azure.json', import.meta.url), JSON.stringify(azure, null, 1) + '\n');
