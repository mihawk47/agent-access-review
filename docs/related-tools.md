# Related tools

agent-access-review is a read-only access review for AI agents that run in source-control CI, plus a local inventory of MCP configs. It answers a different question from an MCP server scanner.

## What this tool reviews

- Which agents exist on GitHub, GitLab, Bitbucket Cloud, and Azure DevOps.
- What each agent can reach: tokens, permissions, secrets, and repositories.
- Who can start it, including whether outsider-written text can reach it.
- Whether that access was used in the last 90 days.
- A proposed narrower policy, replayed against past runs. Nothing is applied.
- MCP servers named in repository configs, and MCP configs on the current machine. Secret values are dropped.
- On GitHub, public CI agents and committed MCP configs, including user-owned repositories, plus unpinned packages and remote MCP hosts. See [recon.md](recon.md).

It does not start MCP servers, call tools, or scan server source code.

## Nearby projects

| Project | Best at |
| --- | --- |
| [ci-agent-audit](https://github.com/layer8labs8/ci-agent-audit) | Prompt injection and unsafe AI agent setups in GitHub Actions and GitLab CI YAML |
| [mcpsec](https://github.com/pfrederiksen/mcpsec) | MCP config checks, approved-server inventory, and OWASP MCP Top 10 findings |
| [snyk/agent-scan](https://github.com/snyk/agent-scan) | Discovering local agents, MCP servers, and skills, then scanning them for prompt injection and related risks |
| [cisco-ai-defense/mcp-scanner](https://github.com/cisco-ai-defense/mcp-scanner) | Scanning MCP servers, tools, prompts, and server source |
| [zizmor](https://github.com/zizmorcore/zizmor) | General GitHub Actions security, such as template injection and token permissions |
| [Mihirajmera/agent-access-review](https://github.com/Mihirajmera/agent-access-review) | A differently scoped access review of MCP client configs and agent manifests, with compliance packets. This repository is [mihawk47/agent-access-review](https://github.com/mihawk47/agent-access-review). |

Use a workflow linter for CI syntax and injection. Use an MCP scanner for server and tool risk. Use this review for the access those CI agents already hold, and for MCP configs that never appear in a repository scan.

The two gaps are described in [shadow-mcp-and-ci-agents.md](shadow-mcp-and-ci-agents.md).
