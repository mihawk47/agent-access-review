# Shadow MCP configs and CI agent privilege

MCP security reviews usually start from a server: its tools, its transport, and whether anyone can call it. Two related problems sit one step earlier. A developer can configure an MCP server that never listens on the network. A CI agent can already hold credentials that no MCP scan will see.

This note describes those two cases, what a read-only inventory should collect, and what it should refuse to collect.

## Shadow MCP is not only a listening server

OWASP MCP09 describes shadow MCP servers as endpoints that appear outside the approved inventory, often discovered by network or cloud scans. That is real. It is also incomplete.

Developers configure MCP clients in files that never become a public route:

- User-level files for Cursor, Claude Desktop, Claude Code, VS Code, Copilot, Codex, Windsurf, and similar clients.
- Managed device files pushed by the organization.
- Project files such as `.mcp.json`, `.cursor/mcp.json`, and `.vscode/mcp.json` that may never be committed.

A repository scan misses the user-level files and any project file that stayed on disk. A network scan misses every stdio server and every local HTTP server that is not currently running. The organization still has MCP use: a named server, a command or URL, and often environment variable names that point at credentials.

That is shadow MCP even when nothing is listening.

### What to inventory

A useful record is small:

| Field | Why it matters |
| --- | --- |
| Device, user, client, path, scope | Where the config lives, and whether it is user, project, or managed |
| Server name, transport, target | What would be started, and whether the target matches the approved catalog |
| Environment variable names | Which credentials the server expects |
| Embedded credential field names | Whether a literal secret is present in the file |
| Disabled flag | Whether the client will actually start it |

Compare names, and targets when the catalog lists them, against an approved list. An unknown name is unapproved. It is not automatically malicious.

### What not to collect

Do not crawl the disk. Read known config paths and named project roots. Do not keep secret values, prompts, chat history, or tool output. Do not start the servers. An unreadable folder is a gap, not a clean result.

Marketplace connectors and hosted connectors that never write a local file will still be missed. Record that limit.

## CI agents already hold privilege

A second gap is the agent that runs in source control, not on a laptop.

Issue triage, merge-request review, and similar jobs are often given an organization, group, workspace, or project secret that another job uses for releases or deploys. The agent only needed a narrow task. The extra credential is still in the environment if outsider-written text reaches the prompt.

On GitLab, Bitbucket Cloud, and Azure DevOps the problem is sharper: in-scope variables are injected into the job even when the job never references them. The agent does not have to "use" the secret for the secret to be available.

This is privilege escalation by scope creep in CI form. The identity is shared. The blast radius is whatever that shared credential can do.

### What a review should answer

For each agent:

1. What can it reach: tokens, permissions, secrets, repositories.
2. Who can start it, including whether outsider text can reach it.
3. Whether that access was used in recent history.
4. Whether the same credential is used by other automation.

A proposal to narrow the policy is useful only when history is complete. Incomplete history is a gap. It is not evidence that a grant is unused.

The review should not apply the change, rotate the secret, or block the run. Those are operator actions.

## How the two problems meet

A CI agent can call MCP servers from a repository config. A developer can add a local MCP server that the repository never contained. A shared CI token can reach the same systems those servers talk to.

Scanning MCP server source does not answer those questions. Reviewing CI YAML for prompt injection does not either. The missing work is an access review of the agent, plus an inventory of MCP configs that never appear in a repository or on the network.

## A read-only starting point

[agent-access-review](https://github.com/mihawk47/agent-access-review) is one open-source implementation of that review. It inventories CI agents on GitHub, GitLab, Bitbucket Cloud, and Azure DevOps, and it inventories known MCP config files on the current machine. It drops secret values, writes proposals to files, and does not change settings.

The same questions can be answered with other tools. The requirement is the inventory and the access review, not a particular scanner.

## Limits

- Config files that use an unknown path are missed.
- A server that is configured is not proof that it ran.
- An agent with no findings has not been certified safe.
- This note does not cover laptop agent processes, chat history, or user-authorized OAuth apps.
