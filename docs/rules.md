# Finding rules

Each finding has a rule, a severity, and evidence. Severities are critical, high, medium, and low.

## untrusted-input

Text written by people without write access reaches an agent that holds write access or secrets.

- Critical when outsiders can start the agent and it can change code, or safeguards are off, or event text is inserted into the prompt.
- High when outsiders can start it and it holds other write access.
- Lower when the agent only reads outsider text, and lower still for hosted agents whose vendor mediates the run.

Private repositories and ordinary fork pull requests, which get a read-only token and no secrets, are not treated as outsider starts.

## unused-write

History is complete, and no run needed a write grant. Unused `contents: write` is high. Other unused writes are medium.

## shared-secret

A credential is also used by other automation, or it is scoped to a whole organization, group, instance, workspace, or project. Model-provider keys are low unless they are shared with other consumers. Deploy, admin, and forge tokens are high.

## no-owner

No CODEOWNERS entry and no identifiable last editor. Local scans skip this rule because they have no edit history.

## exposed-credentials

GitLab injects every in-scope CI/CD variable into a job. Bitbucket injects workspace and repository variables into a pipeline step. An Azure DevOps variable group injects every variable in the group into a pipeline that links it. A credential the job never references is still available to it. Unprotected credentials are high.

## weakened-safeguards

The agent runs with the sandbox or permission checks turned off, or with unrestricted shell access.

## broad-access

Examples: an AI GitHub App installed on every repository with write access, a Duo service account with Maintainer or Owner, or a workflow that inherits a permissive default token.

## idle-agent

No runs in the review window. Higher severity when the idle agent still holds unused write access.

## embedded-credential

An MCP config contains a literal credential. The finding names the field. It does not repeat the value. This applies to repository configs and to configs found by `inventory-mcp`.

## local-only-mcp

A project MCP server is present on disk and was not seen in a repository scan. The finding records that the server is local to that project. It does not claim the server is unsafe.

## unapproved-mcp

`--catalog` was supplied, and a discovered MCP server is not in that catalog. The name must match. If the catalog entry lists targets, the target must match as well. The finding does not claim the server is unsafe. Without a catalog, this rule is not applied.

## unpinned-mcp

The MCP client installs a package with `npx`, `pnpm dlx`, `bunx`, `yarn dlx`, or `uvx` and does not pin a version. A substituted release of that package would run with the client's privileges. Public repositories raise this as high. The finding names the package. It does not include exploit steps.

## third-party-mcp

The MCP client connects to a remote host that is not localhost. If that server is compromised, its tool descriptions and results are untrusted input to the agent. Public repositories raise this as high. Localhost is not flagged. The finding names the host. It does not include exploit steps.

## What is not a finding

Missing data is a gap, not a finding. Incomplete history produces unknown usage. The review does not claim that an agent is safe.
