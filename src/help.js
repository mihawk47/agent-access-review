import fs from 'node:fs';

export const VERSION = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url))).version;
export const NAME = 'agent-access-review';

export const HELP = `Read-only access review for AI agents on GitHub, GitLab, Bitbucket Cloud, and Azure DevOps

Usage:
  ${NAME} [global flags] command [flags]
  ${NAME} [command]

Examples:
  # Review a GitHub organization
  $ GITHUB_TOKEN=... ${NAME} github --org acme

  # Discover public CI agents
  $ GITHUB_TOKEN=... ${NAME} github --find agents --public --no-history

  # Review the demo orgs
  $ ${NAME} demo

  # Search agents in the last review
  $ ${NAME} agents --query triage

Review Commands
  github          Review a GitHub organization, user, or repositories
  gitlab          Review a GitLab group, project, or instance
  bitbucket       Review a Bitbucket Cloud workspace
  azure           Review an Azure DevOps organization
  scan            Review agent configs in a local checkout
  inventory-mcp   List MCP servers on this machine

Inspect Commands
  agents          List or search agents in a saved review
  agent           Show one agent's access, findings, and proposal
  findings        List findings and gaps
  mcp-targets     List MCP hosts and packages
  diff            Compare two review.json files
  evaluate        Replay a proposed policy against past runs

Utility Commands
  catalog         Show or check an approved MCP catalog
  report          Re-analyze saved snapshots
  demo            Review the fictional demo organizations
  help            Help about any command
  version         Print the version

Flags:
      --catalog string         approved MCP catalog file
      --fail-on string         exit 2 if a finding at or above this severity exists (critical, high, medium, low)
  -h, --help                   help for ${NAME}
      --json                   print JSON to stdout
      --out string             output directory (default "review-out")
  -q, --quiet                  write files and print no summary
  -v, --version                print the version

Use "${NAME} [command] --help" for more information about a command.
`;

const reviewFlags = `      --catalog string         approved MCP catalog file
      --days int               look-back window in days (default 90)
      --fail-on string         exit 2 if a finding at or above this severity exists
  -h, --help                   help for this command
      --json                   print JSON to stdout
      --max-repos int          cap on repositories or projects (default 500)
      --out string             output directory (default "review-out")
      --previous string        compare this review with an earlier review.json
  -q, --quiet                  write files and print no summary
      --save-snapshot string   save collected data for later re-analysis`;

export const COMMAND_HELP = {
  github: `Review AI agents on GitHub

Usage:
  ${NAME} github --org <org> [flags]
  ${NAME} github --user <login> [flags]
  ${NAME} github --repo <owner/name> [flags]
  ${NAME} github --find agents|mcp|all [flags]
  ${NAME} github --search <query> [flags]

Examples:
  # Review an organization
  $ GITHUB_TOKEN=... ${NAME} github --org acme

  # Review a personal account
  $ GITHUB_TOKEN=... ${NAME} github --user mihawk47 --public

  # Discover public CI agents
  $ GITHUB_TOKEN=... ${NAME} github --find agents --public --no-history

  # Custom code search
  $ GITHUB_TOKEN=... ${NAME} github --search 'org:acme path:.github/workflows claude-code-action'

Flags:
      --cache string           reuse finished job details from a previous review
      --find string            discover files with code search: agents, mcp, or all
      --max-runs int           cap on runs read per workflow (default 100)
      --no-history             skip run history
      --org string             GitHub organization to review
      --public                 limit listing and search to public repositories
      --repo string            one repository (repeatable)
      --search string          GitHub code search query (repeatable)
      --url string             GitHub Enterprise API URL
      --user string            personal GitHub account to review
${reviewFlags}

Environment:
  GITHUB_TOKEN, GH_TOKEN   required for --find and --search; otherwise public data only
`,
  gitlab: `Review AI agents on GitLab

Usage:
  ${NAME} gitlab --group <group> [flags]
  ${NAME} gitlab --project <group/name> [flags]
  ${NAME} gitlab --all [flags]

Examples:
  # Review a group
  $ GITLAB_TOKEN=... ${NAME} gitlab --group acme

  # Review every project on an instance (administrator)
  $ GITLAB_TOKEN=... ${NAME} gitlab --all --url https://gitlab.example.com --max-repos 5000

Flags:
      --all                    every project on the instance
      --group string           group to review, including subgroups
      --max-runs int           cap on jobs read per project (default 5000)
      --no-duo                 skip GitLab Duo agents and flows
      --project string         one project (repeatable)
      --url string             GitLab instance URL
${reviewFlags}

Environment:
  GITLAB_TOKEN   token with read_api; --all needs an administrator
`,
  bitbucket: `Review AI agents on Bitbucket Cloud

Usage:
  ${NAME} bitbucket --workspace <workspace> [flags]

Examples:
  # Review a workspace
  $ BITBUCKET_TOKEN=... ${NAME} bitbucket --workspace acme

  # Review one repository with an Atlassian API token
  $ BITBUCKET_TOKEN=... BITBUCKET_EMAIL=you@example.com ${NAME} bitbucket --workspace acme --repo api

Flags:
      --email string           Atlassian account email, when the token is an API token
      --repo string            one repository in the workspace
      --workspace string       workspace to review
${reviewFlags}

Environment:
  BITBUCKET_TOKEN   workspace, project, or repository access token
  BITBUCKET_EMAIL   account email when BITBUCKET_TOKEN is an API token
`,
  azure: `Review AI agents on Azure DevOps

Usage:
  ${NAME} azure --org <organization> [flags]

Examples:
  # Review an organization
  $ AZURE_DEVOPS_TOKEN=... ${NAME} azure --org acme

  # Review one project
  $ AZURE_DEVOPS_TOKEN=... ${NAME} azure --org acme --project payments

Flags:
      --org string             Azure DevOps organization
      --project string         one project in that organization
      --url string             Azure DevOps Server URL
${reviewFlags}

Environment:
  AZURE_DEVOPS_TOKEN   personal access token (Code, Build, Variable Groups, Service Connections, Project read)
`,
  scan: `Review agent configs in a local checkout

Usage:
  ${NAME} scan <dir> [flags]

Examples:
  # Scan the current directory
  $ ${NAME} scan .

  # Treat the checkout as a public GitHub repository
  $ ${NAME} scan . --platform github --visibility public --fail-on high

Flags:
      --catalog string         approved MCP catalog file
      --fail-on string         exit 2 if a finding at or above this severity exists
  -h, --help                   help for scan
      --json                   print JSON to stdout
      --out string             output directory (default "review-out")
      --platform string        github, gitlab, bitbucket, or azure
  -q, --quiet                  write files and print no summary
      --visibility string      public or private
`,
  'inventory-mcp': `List MCP servers on this machine

Usage:
  ${NAME} inventory-mcp [flags]

Examples:
  # Inventory the current project
  $ ${NAME} inventory-mcp --root .

  # Compare with an approved catalog
  $ ${NAME} inventory-mcp --root . --catalog examples/mcp-allowlist.yml

Flags:
      --catalog string         approved MCP catalog file
      --fail-on string         exit 2 if a finding at or above this severity exists
  -h, --help                   help for inventory-mcp
      --json                   print JSON to stdout
      --out string             output directory (default "review-out")
  -q, --quiet                  write files and print no summary
      --root string            project directory to search (repeatable)
      --save-snapshot string   save the inventory snapshot
`,
  catalog: `Show or check an approved MCP catalog

Usage:
  ${NAME} catalog show <file>
  ${NAME} catalog check <file> [snapshot.json] [flags]

Examples:
  # Print the approved servers
  $ ${NAME} catalog show examples/mcp-allowlist.yml

  # Compare a live inventory with the catalog
  $ ${NAME} catalog check examples/mcp-allowlist.yml --root .

Flags:
      --fail-on string         exit 2 if a finding at or above this severity exists
  -h, --help                   help for catalog
      --json                   print JSON to stdout
      --out string             output directory (default "review-out")
  -q, --quiet                  write files and print no summary
      --root string            project directory for a fresh inventory (repeatable)
`,
  report: `Re-analyze saved snapshots

Usage:
  ${NAME} report <snapshot.json>... [flags]

Examples:
  # Combine GitHub and GitLab snapshots
  $ ${NAME} report gh.snapshot.json gl.snapshot.json

Flags:
      --catalog string         approved MCP catalog file
      --fail-on string         exit 2 if a finding at or above this severity exists
  -h, --help                   help for report
      --json                   print JSON to stdout
      --out string             output directory (default "review-out")
      --previous string        compare with an earlier review.json
  -q, --quiet                  write files and print no summary
`,
  agents: `List or search agents in a saved review

Usage:
  ${NAME} agents [review.json|snapshot.json] [flags]

Examples:
  # List agents from the last review
  $ ${NAME} agents

  # Search by name or grant
  $ ${NAME} agents --query triage

Flags:
  -h, --help                   help for agents
      --json                   print JSON to stdout
      --out string             directory that holds review.json (default "review-out")
      --query string           filter by name, repository, owner, platform, or grant
`,
  agent: `Show one agent's access, findings, and proposal

Usage:
  ${NAME} agent <id-or-name> [review.json|snapshot.json] [flags]

Examples:
  # Show an agent from the last review
  $ ${NAME} agent "Issue triage"

Flags:
  -h, --help                   help for agent
      --json                   print JSON to stdout
      --out string             directory that holds review.json (default "review-out")
`,
  findings: `List findings and gaps from a saved review

Usage:
  ${NAME} findings [review.json|snapshot.json] [flags]

Examples:
  # Print findings from the last review
  $ ${NAME} findings

Flags:
  -h, --help                   help for findings
      --json                   print JSON to stdout
      --out string             directory that holds review.json (default "review-out")
`,
  'mcp-targets': `List MCP hosts and packages from a saved review

Usage:
  ${NAME} mcp-targets [review.json|snapshot.json] [flags]

Examples:
  # List MCP targets from the last review
  $ ${NAME} mcp-targets

  # Show unpinned packages
  $ ${NAME} mcp-targets --query unpinned

Flags:
  -h, --help                   help for mcp-targets
      --json                   print JSON to stdout
      --out string             directory that holds review.json (default "review-out")
      --query string           filter by name, host, package, repo, unpinned, or remote
`,
  diff: `Compare two review.json files

Usage:
  ${NAME} diff <previous-review.json> <current-review.json> [flags]

Examples:
  # Compare the previous review with the current one
  $ ${NAME} diff previous-review.json review-out/review.json

Flags:
  -h, --help                   help for diff
      --json                   print JSON to stdout
`,
  evaluate: `Replay a proposed policy against past runs

Usage:
  ${NAME} evaluate <snapshot.json> <policy.yml> [flags]

Examples:
  # Replay a proposal against a snapshot
  $ ${NAME} evaluate gh.snapshot.json review-out/proposals/<agent>.yml

Flags:
  -h, --help                   help for evaluate
      --json                   print JSON to stdout
`,
  demo: `Review the fictional demo organizations

Usage:
  ${NAME} demo [flags]

Examples:
  # Run the demo
  $ ${NAME} demo

Flags:
      --catalog string         approved MCP catalog file
      --fail-on string         exit 2 if a finding at or above this severity exists
  -h, --help                   help for demo
      --json                   print JSON to stdout
      --out string             output directory (default "review-out")
  -q, --quiet                  write files and print no summary
`,
};

export const COMMANDS = Object.keys(COMMAND_HELP);
