# Architecture

agent-access-review turns a GitHub organization, GitLab group, Bitbucket workspace, or Azure DevOps organization into a review packet for each AI agent. It reads configuration and history. It does not change settings. How this differs from MCP server scanners is in [related-tools.md](related-tools.md). Authorized public recon is in [recon.md](recon.md).

## Flow

1. **Collect.** `src/github/collect.js`, `src/gitlab/collect.js`, `src/bitbucket/collect.js`, or `src/azure/collect.js` reads repositories, agent configuration, secret *names*, and recent runs. GitHub `--find` and `--search` use `src/github/search.js` to discover repositories with code search before collection. A local scan in `src/local.js` reads a checkout and records that history is unavailable. `src/mcp-inventory.js` reads known MCP config files for the current user and for project roots. It does not crawl the disk.
2. **Analyze.** The matching analyzer finds agents from `src/catalog.js`, resolve owners, and estimate what each agent can reach. `src/mcp.js` reduces MCP configs to names, targets, packages, pin status, and remote hosts.
3. **Review.** `src/review.js` turns those facts into findings across every snapshot in the run. `src/propose.js` proposes a narrower policy and replays past runs against it. When `--catalog` is supplied, `src/mcp-catalog.js` marks each MCP server approved or unapproved. Unpinned packages and remote MCP hosts become `unpinned-mcp` and `third-party-mcp`.
4. **Drift.** `src/drift.js` compares two `review.json` files: added and removed agents, grant changes, and new or resolved findings.
5. **Report.** `src/report/` writes HTML, JSON, SARIF, one proposal file per agent, `drift.json` when a previous review was supplied, and `mcp-inventory.json` after an inventory run. `src/cli.js` prints the same review in the terminal: agents, access, MCP servers, findings, and gaps. `agents`, `agent`, `findings`, and `mcp-targets` inspect a saved review.

Snapshots are the boundary between collection and analysis. `agent-access-review report` re-analyzes a saved snapshot without calling the platform again. Several snapshots can be reviewed together so one packet covers every connected SCM.

## What collection keeps

- Workflow and CI files, after common token formats are redacted.
- Secret and variable names, never values. GitLab, Bitbucket, and Azure DevOps can return values; the collector drops them immediately.
- MCP configs reduced to server names, targets, package names, pin status, remote hosts, and environment variable names. Inventory records also keep the client, path, and scope. Secret values, prompts, chat history, and tool output are not kept.
- Run and job conclusions, used only to judge whether a grant was exercised.

Anything the token cannot read becomes a data gap. The report lists those gaps. A missing endpoint is a gap, not a silent omission.

## How agents are recognized

An agent is a catalog match: a known action, a non-interactive CLI invocation, a known image, an installed AI GitHub App, Copilot, a GitLab Duo flow, or a Bitbucket Pipelines agent. A reusable GitHub workflow is reviewed through the workflow that calls it. If GitLab cannot return a merged CI configuration, includes are followed, including files in other projects the token can read. Azure DevOps pipelines are reviewed with the local templates they name.

## Usage

These platforms do not log which permission a run used. Usage is inferred from the steps that ran and from visible side effects. Incomplete history never produces an "unused" conclusion or a proposal.

## Safety properties

- The HTTP client allows GET, and POST only for GraphQL queries. Credentials are not sent to another origin.
- Proposals are written to files. Nothing is applied.
- An agent with no findings has not been certified safe.
