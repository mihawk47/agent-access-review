# agent-access-review

A read-only access review for the AI agents running on GitHub, GitLab, Bitbucket Cloud, and Azure DevOps.

It finds agents, works out what each one can reach and who can start it, compares that with the last 90 days of activity, and writes a review packet per agent with a proposed narrower policy. It never changes settings or blocks runs.

On GitHub it can also discover public CI agents and committed MCP configs (`--find`, `--search`, `--user`, `--public`) and list MCP hosts and unpinned packages as supply-chain trust boundaries. See [docs/recon.md](docs/recon.md).

## Try it

Requires Node.js 22 or later.

```sh
npm install
npm run demo          # fictional GitHub, GitLab, Bitbucket, and Azure DevOps orgs
agent-access-review agents --query triage
agent-access-review agent "Issue triage"
open review-out/report.html
```

From a clone, `npm link` puts `agent-access-review` on your PATH. After the package is published, `npx agent-access-review demo` will do the same without a clone.

```sh
agent-access-review --version
agent-access-review --help
agent-access-review github --help
```

## Usage

Run `npm link` in the clone to put `agent-access-review` on your PATH, or call `node bin/agent-access-review.js` directly.

```sh
# GitHub organization (apps, org secrets, Copilot policy)
GITHUB_TOKEN=... agent-access-review github --org acme
GITHUB_TOKEN=... agent-access-review github --org acme --find all --public --no-history
GITHUB_TOKEN=... agent-access-review github --repo acme/api
# Personal account or a single public repository
GITHUB_TOKEN=... agent-access-review github --user mihawk47 --public
GITHUB_TOKEN=... agent-access-review github --repo mihawk47/agent-access-review
# Public recon across GitHub, no org required
GITHUB_TOKEN=... agent-access-review github --find agents --public --no-history
agent-access-review mcp-targets
# GitHub Enterprise Server
GITHUB_TOKEN=... agent-access-review github --org acme --url https://github.example.com/api/v3

# GitLab group (including subgroups), or single projects
GITLAB_TOKEN=... agent-access-review gitlab --group acme
GITLAB_TOKEN=... agent-access-review gitlab --group acme --url https://gitlab.example.com

# Every project on a GitLab instance, across all groups and user namespaces.
# Needs a token of a GitLab administrator. Raise --max-repos for large instances.
GITLAB_TOKEN=... agent-access-review gitlab --all --url https://gitlab.example.com --max-repos 5000

# Bitbucket Cloud workspace, or one repository
BITBUCKET_TOKEN=... agent-access-review bitbucket --workspace acme
BITBUCKET_TOKEN=... BITBUCKET_EMAIL=you@example.com agent-access-review bitbucket --workspace acme --repo api

# Azure DevOps organization, or one project
AZURE_DEVOPS_TOKEN=... agent-access-review azure --org acme
AZURE_DEVOPS_TOKEN=... agent-access-review azure --org acme --project payments

# A checkout on disk, with no network access
agent-access-review scan . --fail-on high

# MCP servers installed for this user and for local projects
agent-access-review inventory-mcp --root . --root ~/src/other-app
agent-access-review inventory-mcp --root . --catalog examples/mcp-allowlist.yml
agent-access-review catalog show examples/mcp-allowlist.yml
agent-access-review catalog check examples/mcp-allowlist.yml --root .
```

Save snapshots to combine platforms in one report or to re-run the analysis later:

```sh
agent-access-review github --org acme --save-snapshot gh.snapshot.json
agent-access-review gitlab --group acme --save-snapshot gl.snapshot.json
agent-access-review bitbucket --workspace acme --save-snapshot bb.snapshot.json
agent-access-review azure --org acme --save-snapshot ado.snapshot.json
agent-access-review report gh.snapshot.json gl.snapshot.json bb.snapshot.json ado.snapshot.json
```

A review prints agents, access, findings, and gaps in the terminal. Search the last review, or inspect one agent:

```sh
agent-access-review agents --query triage
agent-access-review agent "Issue triage"
agent-access-review findings
agent-access-review mcp-targets
agent-access-review mcp-targets --query unpinned
```

Compare this review with the previous `review.json` to see added agents, removed agents, grant changes, and new or resolved findings:

```sh
agent-access-review github --org acme --previous review-out/review.json --out review-out
agent-access-review diff previous-review.json review-out/review.json
```

To test your own edit of a proposed policy against past runs:

```sh
agent-access-review evaluate gh.snapshot.json review-out/proposals/<agent>.yml
```

Other options: `--days`, `--max-runs`, `--max-repos`, `--out`, `--cache <dir>`, `--previous <file>`, `--email <email>`, `--root <dir>`, `--catalog <file>`, `--no-duo`, `--fail-on <severity>`, `--user <login>`, `--find agents|mcp|all`, `--search <query>`, `--public`, `--no-history`.

`--org` is the main GitHub organization review. `--user` reviews a personal account. `--find` and `--search` discover repositories with GitHub code search and do not require `--org`; pass `--public` to stay on public repositories, including user-owned open source projects. `--find` and `--search` need a token with code search access. `--no-history` skips run history for a faster pass. Details are in [docs/recon.md](docs/recon.md).

`inventory-mcp` reads known user, managed, and project MCP config files. It does not use the network. `--root` can be repeated. If it is omitted, the command uses recently opened Cursor and VS Code workspaces and does not search the rest of the disk. If no project roots are found, that is recorded as a gap. A project folder the process cannot list is also a gap. If Node cannot read the current directory, `cd` to a readable folder such as your home directory and retry.

`--catalog` compares every discovered MCP server with an approved list. Copy `examples/mcp-allowlist.yml`. A server matches by name. If the catalog entry lists targets, the discovered target must be one of them. Without `--catalog`, the review does not raise `unapproved-mcp`.

Every review command prints the result in the terminal: agents, access, findings, and gaps. `inventory-mcp` and `catalog check` print servers and approval. `--json` prints JSON to stdout. The HTML report is still written. `catalog show` prints the approved list. `agents`, `agent`, `findings`, and `mcp-targets` read `review-out/review.json` unless you pass a review or snapshot file. `mcp-targets` lists unique MCP hosts and packages from that review.

`--cache` stores job details of finished GitHub runs. Those records do not change, so a later review can skip fetching them again.

Scheduled reviews: copy `examples/scheduled-github.yml`, `examples/scheduled-gitlab.yml`, `examples/scheduled-bitbucket.yml`, or `examples/scheduled-azure.yml`. Keep the previous `review.json` and pass `--previous` so the next run reports drift.

### Output

| File | Contents |
| --- | --- |
| `report.html` | Self-contained, searchable report |
| `review.json` | Full results, including a per-platform inventory |
| `findings.sarif` | Findings for code scanning tools |
| `proposals/*.yml` | One proposed policy per agent. Nothing is applied. |
| `drift.json` | Present when `--previous` was used |
| `mcp-inventory.json` | Present after `inventory-mcp`. Server names and targets only. |

## What it covers

| | GitHub | GitLab | Bitbucket Cloud | Azure DevOps |
| --- | --- | --- | --- | --- |
| CI agents | Actions workflows, reusable workflows, and GitHub Agentic Workflows | CI/CD jobs, including merged includes and includes from other projects | Pipeline steps, including Pipelines agents | YAML pipelines and local templates |
| Hosted agents | Copilot cloud agent, installed AI GitHub Apps | Duo flows and external agents | Pipelines agents declared in `bitbucket-pipelines.yml` | Copilot sessions are not exposed; those actions appear as the signed-in user |
| Credentials | Actions secrets and the job token | CI/CD variables injected into every in-scope job | Workspace, repository, and deployment variables, plus the Pipelines OAuth token | Variable groups and service connections |
| Config | MCP server configs in repositories | Same | Same | Same |

`inventory-mcp` also reads MCP configs on the current machine: user-level files for Cursor, Claude Desktop, Claude Code, VS Code, Copilot, Codex, Windsurf, and Devin, plus project files under each `--root`. Each record keeps the device, user, client, path, scope, server name, transport, target, environment variable names, embedded credential field names, and whether the server is disabled.

Owners come from CODEOWNERS, falling back to the last person who edited the file.

## Findings

- **untrusted-input**: text written by people without write access reaches an agent that holds write access or secrets.
- **unused-write**: write access that no run needed.
- **shared-secret**: a credential also used by other automation, or scoped to a whole org, group, workspace, or project.
- **no-owner**: nobody accountable was found.
- **exposed-credentials**: GitLab, Bitbucket, and Azure DevOps inject in-scope variables into a job, including ones it never references.
- **weakened-safeguards**: sandbox or permission checks are off.
- **broad-access**: org-wide app installs, elevated roles, or permissive default tokens.
- **idle-agent**: no runs in the window.
- **embedded-credential**: a literal credential in an MCP config.
- **local-only-mcp**: a project MCP server is on disk and was not seen in a repository scan.
- **unapproved-mcp**: an MCP server is missing from the approved catalog, or its target is not approved for that name.
- **unpinned-mcp**: an MCP client installs a package without a pinned version.
- **third-party-mcp**: an MCP client connects to a remote host. A compromise of that host is untrusted input to the agent.

## How usage is judged

These platforms do not log which permission each run exercised, so usage is inferred from the steps and jobs that ran and from visible side effects such as pull requests opened by a bot.

- **Used**: a run executed something that needs the grant, or its effect was seen.
- **Possibly used**: a run had the grant and the evidence cannot rule use out.
- **Unused**: history is complete and nothing that ran could have used it.
- **Unknown**: history is missing or incomplete.

Proposals are generated only from complete history. Grants with uncertain use are kept. The exception is a variable a job never references: isolating it is proposed as an *inferred* change, and the runs that could be affected are listed. Proposals are written to files. Nothing is applied.

## Tokens

Use read-only credentials. Anything the token cannot read is listed as a data gap in the report.

**GitHub.** For `--public` recon, a fine-grained token with Contents read on public repositories (or a classic token with `public_repo`) is enough. Org-admin endpoints are skipped. For a full organization review, add Metadata, Actions, Secrets, Environments, Issues, and Pull requests, plus Administration and Copilot agent settings; listing installed apps requires an organization owner. A classic token then needs `repo` and `read:org`. `--find` and `--search` use the code search API. On GitHub Enterprise Server, pass `--url https://<host>/api/v3`. Endpoints that server does not provide are listed as gaps.

**GitLab.** A token with `read_api`. Project variables need the Maintainer role and group variables need Owner. `--all` needs a GitLab administrator, who can read every project, group, and instance CI/CD variable. Duo data comes from experimental GraphQL fields: `aiCatalogConfiguredItems` from GitLab 18.2 and `aiFlowTriggers` from 18.3. Self-managed Duo Agent Platform starts at 18.4 and is generally available from 18.8. If those fields are unavailable, that is recorded as a gap.

**Bitbucket Cloud.** A workspace, project, or repository access token with `repository`, `pipeline`, and `account` read scopes. An Atlassian API token also works when you pass `--email` or set `BITBUCKET_EMAIL`. Workspace variables need permission to read workspace settings.

**Azure DevOps.** A personal access token with Code (Read), Build (Read), Variable Groups (Read), Service Connections (Read), and Project and Team (Read). The collector keeps secret names and drops values.

## Handling of secrets

GitLab and Bitbucket APIs can return variable values. Azure DevOps returns non-secret variable group values. The collectors discard those values immediately and keep only names and flags. MCP configs are reduced to names and targets, and common token formats in config files are redacted. Snapshots and reports still describe your infrastructure, so store them accordingly.

## Limits

- Agents are recognized from a catalog. An agent hidden inside a custom binary or an unknown action is missed.
- Only the default branch is inspected.
- The reach of a personal access token is unknown unless a GitLab project or group token has a matching name.
- Azure DevOps does not expose Copilot agent sessions.
- Bitbucket Cloud does not report whether fork pull request pipelines run in the parent repository. That is treated as unknown.
- Laptop agent processes, chat history, and user-authorized OAuth apps are out of scope. `inventory-mcp` reads local MCP config files only.
- Marketplace connectors and Claude.ai connectors that never write a local file are not inventoried.
- `--find` and `--search` only see files GitHub has indexed, usually on the default branch. GitLab, Bitbucket, and Azure DevOps have no equivalent discover command yet.
- An agent with no findings has not been certified safe.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md), [docs/architecture.md](docs/architecture.md), [docs/rules.md](docs/rules.md), [docs/related-tools.md](docs/related-tools.md), [docs/shadow-mcp-and-ci-agents.md](docs/shadow-mcp-and-ci-agents.md), and [docs/recon.md](docs/recon.md). Report vulnerabilities as described in [SECURITY.md](SECURITY.md).

Run `npm test`. After editing `scripts/make-demo.js`, run `node scripts/make-demo.js`.
