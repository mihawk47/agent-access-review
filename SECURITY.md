# Security

agent-access-review is a read-only reviewer. It should never change GitHub, GitLab, Bitbucket, or Azure DevOps settings, never change MCP servers, and never keep secret values. `inventory-mcp` reads known MCP config files for the current user and named project roots. It does not crawl the disk or collect prompts, chat history, or tool output.

## Reporting a vulnerability

Please do not open a public issue for a vulnerability in this tool. Use GitHub's private vulnerability reporting on this repository, or contact the maintainer through the GitHub account that owns the repository.

Include the affected version, how to reproduce the problem, and the impact. Do not include live credentials or reports from systems you do not own.

## What to expect

We will acknowledge the report, investigate it, and say whether a fix is planned. Please give us time to release a fix before any public disclosure.

## Scope

In scope: secret values retained in snapshots or reports, the collector sending credentials to another host, and the collector making a write request.

Out of scope: findings produced by reviewing an organization you are authorized to review, missing agents that are outside the documented catalog, and authorized reviews of public repositories.

Use `--find` and `--search` only against organizations and public repositories you are allowed to test. The tool lists agent configs and MCP trust boundaries. It does not exploit servers or produce payloads.
