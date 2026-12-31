# Authorized recon

This tool is a read-only reviewer. Corporate security engineers can use the same review for governance of their own org, and for authorized testing of public agent and MCP configs.

It does not change settings, start MCP servers, call tools, or exploit hosts. Use it only on organizations, repositories, and devices you are allowed to review.

## What a public review can see

On a public GitHub repository, without org-admin access, the collector can still read:

- Workflow files that declare CI agents.
- Permissions, triggers, and outsider-start conditions in those files.
- MCP configs committed in the default branch: server names, targets, package names, and remote hosts.

It cannot read secret values. Secret *names* are visible only when the token can list secrets. Missing APIs are gaps, not a clean bill of health.

## Discover CI agents

`--org` is still the main GitHub path. It reviews the organization, including apps, org secrets, and the Copilot policy. `--user` is the same idea for a personal account. `--find` and `--search` can use either, or neither.

Code search needs a GitHub token with contents read. `--public` keeps the search on public repositories.

```sh
GITHUB_TOKEN=... agent-access-review github --org acme
GITHUB_TOKEN=... agent-access-review github --org acme --find all --public --no-history
GITHUB_TOKEN=... agent-access-review github --user mihawk47 --find mcp --public --no-history
GITHUB_TOKEN=... agent-access-review github --find agents --public --no-history
GITHUB_TOKEN=... agent-access-review github --repo mihawk47/agent-access-review
```

`--find` without `--org` or `--user` searches whatever the token can see, including user-owned open source projects. Pass `--public` to stay on public repositories.

`--no-history` skips run history so the pass is faster. Unused-write findings are then omitted because history is incomplete.

A custom query:

```sh
GITHUB_TOKEN=... agent-access-review github --search 'org:acme path:.github/workflows claude-code-action' --public --no-history
```

Inspect the last review:

```sh
agent-access-review agents --query contents
agent-access-review findings
agent-access-review mcp-targets
agent-access-review mcp-targets --query unpinned
```

## Permission issues the review already raises

On public repositories these findings are the recon surface:

- **untrusted-input**: outsider-written text reaches an agent that holds write access or secrets.
- **broad-access** and **weakened-safeguards**: the agent is wider than the job.
- **shared-secret** and **exposed-credentials**: when the token can see secret names.

Private repositories and ordinary fork pull requests are not treated as outsider starts.

## MCP targets as a supply-chain trust boundary

A committed MCP config is an install and a trust decision. If the package or the remote server is compromised, the client feeds that server's tool descriptions and results into the agent. That is the prompt-injection path after a supply-chain hit.

The review records:

- Server name, transport, and target.
- Package and whether the version is pinned (`npx` / `uvx` without a version is **unpinned-mcp**).
- Remote host (**third-party-mcp**). Localhost is not treated as remote.
- Credential *names*, never values.

Pin versions, allowlist hosts, and prefer an internal MCP gateway. The finding names the trust boundary. It does not claim the server is already malicious, and it does not include exploit steps.

## Limits

- Code search only sees the default branch and files GitHub has indexed.
- An agent hidden in a custom binary is missed.
- Marketplace connectors that never write a file are missed.
- GitLab, Bitbucket, and Azure DevOps recon still use `--group`, `--workspace`, or `--org`. Code search for those platforms is not in this command yet.
