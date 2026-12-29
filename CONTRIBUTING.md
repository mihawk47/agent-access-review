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
- `src/mcp-inventory.js`: local MCP inventory for the current user and project roots.
- `src/mcp-catalog.js`: approved MCP catalog matching.
- `src/cli.js`: terminal output for reviews, agent search, inventory, and catalog commands.
- `src/github/`, `src/gitlab/`, `src/bitbucket/`, and `src/azure/`: collection and analysis for each platform.
- `src/drift.js`: comparison of two review results.
- `src/review.js` and `src/propose.js`: findings and proposed policies.
- `src/report/`: HTML, JSON, and SARIF output.
- `docs/architecture.md` and `docs/rules.md`: how the review is put together and what each finding means.

Keep collection read-only. The HTTP client refuses writes, and tests should keep doing that.

## Pull requests

1. Add or update a test for the behavior you change.
2. Run `npm test`.
3. If you change `scripts/make-demo.js`, regenerate the demo with `node scripts/make-demo.js`.
4. Describe the user-visible effect in the pull request.

Do not include real tokens, snapshots from private organizations, or unredacted credentials.

## Reporting problems

Use the issue templates. For a security problem in this tool, follow [SECURITY.md](SECURITY.md).
