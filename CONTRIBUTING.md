# Contributing

Thanks for helping improve agent-access-review. This tool is read-only: it reports access and never changes settings or blocks runs.

## Setup

Requires Node.js 22 or later.

```sh
npm install
npm test
npm run demo
```

## Where changes go

- `src/catalog.js`: recognized actions, CLIs, images, apps, GitLab templates, and MCP config paths. Most new agents belong here.
- `src/github/search.js`: GitHub code-search queries for `--find` and `--search`.
- `src/mcp.js`: MCP config parsing, including package pin status and remote hosts.
- `src/mcp-inventory.js`: local MCP inventory for the current user and project roots.
- `src/mcp-catalog.js`: approved MCP catalog matching.
- `src/cli.js`: terminal output for reviews, agent search, MCP targets, inventory, and catalog commands.
- `src/help.js`: `--help` and `--version` text. Keep it short: Usage, Examples, grouped commands, Flags. Command flags belong on `command --help`.
- `src/github/`, `src/gitlab/`, `src/bitbucket/`, and `src/azure/`: collection and analysis for each platform.
- `src/drift.js`: comparison of two review results.
- `src/review.js` and `src/propose.js`: findings and proposed policies.
- `src/report/`: HTML, JSON, and SARIF output.
- `docs/architecture.md`, `docs/rules.md`, and `docs/recon.md`: how the review is put together, what each finding means, and GitHub public recon.

Keep collection read-only. The HTTP client refuses writes, and tests should keep doing that.

## Pull requests

1. Add or update a test for the behavior you change.
2. Run `npm test`.
3. If you change `scripts/make-demo.js`, regenerate the demo with `node scripts/make-demo.js`.
4. Describe the user-visible effect in the pull request.

Do not include real tokens, snapshots from private organizations, or unredacted credentials.

## Reporting problems

Use the issue templates. For a security problem in this tool, follow [SECURITY.md](SECURITY.md).
