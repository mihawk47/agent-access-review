# GitHub recon and MCP supply-chain review

This tool is a read-only reviewer. Use it for governance of an organization you administer, and for authorized review of public agent and MCP configs.

It does not change settings, start MCP servers, call tools, or exploit hosts. Use it only on organizations, accounts, repositories, and devices you are allowed to review.

## Flags

| Flag | What it does |
| --- | --- |
| `--org <org>` | Main GitHub path. Reviews every repository in the organization, plus apps, org secrets, and the Copilot policy. |
| `--user <login>` | Reviews repositories owned by a personal GitHub account. There is no org app or Copilot-org policy on a user account. |
| `--repo <owner/name>` | Reviews one repository. Repeatable. Works for org and user-owned repos. |
| `--find agents` | Code-search for known agent Actions, then review the matching repositories. |
| `--find mcp` | Code-search for committed MCP config filenames, then review those repositories. |
| `--find all` | Both of the above. |
| `--search <query>` | A GitHub code-search query. Repeatable. Combined with `--org` or `--user` when those flags are set. |
| `--public` | Keep listing and search on public repositories. |
| `--no-history` | Skip run history. Faster. Unused-write findings and proposals are omitted because history is incomplete. |

`--org` is not required for `--find` or `--search`. `--org` and `--user` cannot be combined. `--find` cannot be combined with `--repo`.

`--find` and `--search` need `GITHUB_TOKEN` (or `GH_TOKEN`) with code search access. Fine-grained tokens need Contents read on public repositories (or `public_repo` on a classic token). That is enough for `--public`. Org apps, org secrets, default workflow permissions, and Copilot policy still need an org-admin token; `--public` skips those endpoints instead of recording 403/404 gaps.

GitHub's REST code search rejects parenthesized `OR` groups and more than five operators, so `--find` issues several short queries. A token that can only see public repositories already limits hits to public files; `--public` then drops any private repository that still appears. If every search query is rejected, `--org` or `--user` lists repositories instead.

## Commands

Organization governance (apps, org secrets, Copilot policy):

```sh
GITHUB_TOKEN=... agent-access-review github --org acme
GITHUB_TOKEN=... agent-access-review github --org acme --find all --public --no-history
GITHUB_TOKEN=... agent-access-review github --repo acme/api
```

Personal account or a single public repository:

```sh
GITHUB_TOKEN=... agent-access-review github --user mihawk47 --public
GITHUB_TOKEN=... agent-access-review github --user mihawk47 --find mcp --public --no-history
GITHUB_TOKEN=... agent-access-review github --repo mihawk47/agent-access-review
```

Public discovery without naming an org or user. `--public` keeps the search on public repositories, including user-owned open source projects:

```sh
GITHUB_TOKEN=... agent-access-review github --find agents --public --no-history
GITHUB_TOKEN=... agent-access-review github --find mcp --public --no-history
GITHUB_TOKEN=... agent-access-review github --search 'path:.github/workflows claude-code-action' --public --no-history
```

Inspect the last review (`review-out/review.json` unless you pass a file):

```sh
agent-access-review agents --query contents
agent-access-review findings
agent-access-review mcp-targets
agent-access-review mcp-targets --query unpinned
agent-access-review mcp-targets --query mcp.vendor.test
```

`mcp-targets` lists unique MCP server names, hosts, packages, pin status, and the repositories that configure them. `--query` matches name, host, package, target, repository, or `unpinned` / `remote`. `--json` prints the list as JSON.

## What a public review can see

On a public GitHub repository, without org-admin access, the collector can still read:

- Workflow files that declare CI agents.
- Permissions, triggers, and outsider-start conditions in those files.
- MCP configs committed on the default branch: server names, targets, package names, pin status, and remote hosts.

It cannot read secret values. Secret *names* are visible only when the token can list secrets. Missing APIs are gaps, not a clean bill of health.

`--find agents` searches `.github/workflows` for catalogued agent actions (Claude Code, Codex, Gemini CLI, OpenHands, and the rest of `src/catalog.js`). `--find mcp` searches known MCP filenames such as `mcp.json`, `.mcp.json`, and `.cursor/mcp.json`.

## Permission findings

On public repositories these findings are the recon surface:

- **untrusted-input**: outsider-written text reaches an agent that holds write access or secrets.
- **broad-access** and **weakened-safeguards**: the agent is wider than the job.
- **shared-secret** and **exposed-credentials**: when the token can see secret names.

Private repositories and ordinary fork pull requests are not treated as outsider starts.

## MCP targets as a supply-chain trust boundary

A committed MCP config is an install and a trust decision. If the package or the remote server is compromised, the client feeds that server's tool descriptions and results into the agent. That is untrusted input after a supply-chain hit.

The review records:

- Server name, transport, and target.
- Package and whether the version is pinned. `npx`, `pnpm dlx`, `bunx`, `yarn dlx`, or `uvx` without a version is **unpinned-mcp**.
- Remote host (**third-party-mcp**). `localhost`, `127.0.0.1`, and `::1` are not treated as remote.
- Credential *names*, never values.

Public repositories raise `unpinned-mcp` and `third-party-mcp` as high. Private repositories raise them as medium.

Pin versions, allowlist hosts, and prefer an internal MCP gateway. The finding names the trust boundary. It does not claim the server is already malicious, and it does not include exploit steps.

The same classification applies to `inventory-mcp` results on the current machine.

## Limits

- Code search only sees files GitHub has indexed, usually on the default branch.
- An agent hidden in a custom binary or an unknown action is missed.
- Marketplace connectors that never write a file are missed.
- GitLab, Bitbucket, and Azure DevOps recon still use `--group`, `--workspace`, or `--org`. Those platforms have no `--find` code search yet.
- `--max-repos` (default 500) caps how many matching repositories are reviewed.
