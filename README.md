# agent-access-review

A read-only access review for the AI agents running in your GitHub organization and GitLab group.

It finds agents, works out what each one can reach and who can start it, compares that with the last 90 days of activity, and writes a review packet per agent with a proposed narrower policy. It never changes settings or blocks runs.

## Try it

Requires Node.js 20 or later.

```sh
npm install
npm run demo          # fictional GitHub org and GitLab group
open review-out/report.html
```

## Usage

Run `npm link` in the clone to put `agent-access-review` on your PATH, or call `node bin/agent-access-review.js` directly.

```sh
# GitHub organization, or single repositories
GITHUB_TOKEN=... agent-access-review github --org acme
GITHUB_TOKEN=... agent-access-review github --repo acme/api

# GitLab group (including subgroups), or single projects
GITLAB_TOKEN=... agent-access-review gitlab --group acme
GITLAB_TOKEN=... agent-access-review gitlab --group acme --url https://gitlab.example.com

# Every project on a GitLab instance, across all groups and user namespaces.
# Needs a token of a GitLab administrator. Raise --max-repos for large instances.
GITLAB_TOKEN=... agent-access-review gitlab --all --url https://gitlab.example.com --max-repos 5000

# A checkout on disk, with no network access
agent-access-review scan . --fail-on high
```

Save snapshots to combine platforms in one report or to re-run the analysis later:

```sh
agent-access-review github --org acme --save-snapshot gh.snapshot.json
agent-access-review gitlab --group acme --save-snapshot gl.snapshot.json
agent-access-review report gh.snapshot.json gl.snapshot.json
```

To test your own edit of a proposed policy against past runs:

```sh
agent-access-review evaluate gh.snapshot.json review-out/proposals/<agent>.yml
```

Other options: `--days`, `--max-runs`, `--max-repos`, `--out`, `--no-duo`, `--fail-on <severity>`.

### Output

| File | Contents |
| --- | --- |
| `report.html` | Self-contained, searchable report |
| `review.json` | Full results |
| `findings.sarif` | Findings for code scanning tools |
| `proposals/*.yml` | One proposed policy per agent |

## What it covers

| | GitHub | GitLab |
| --- | --- | --- |
| CI agents | Actions workflows and GitHub Agentic Workflows | CI/CD jobs, including merged includes |
| Hosted agents | Copilot cloud agent, installed AI GitHub Apps | Duo flows and external agents |
| Config | MCP server configs in repositories | Same |

Owners come from CODEOWNERS, falling back to the last person who edited the file.

## Findings

- **untrusted-input**: text written by people without write access reaches an agent that holds write access or secrets.
- **unused-write**: write access that no run needed.
- **shared-secret**: a credential also used by other automation, or scoped to a whole org or group.
- **no-owner**: nobody accountable was found.
- **exposed-credentials**: GitLab injects every in-scope CI/CD variable into a job, including ones it never references.
- **weakened-safeguards**: sandbox or permission checks are off.
- **broad-access**: org-wide app installs, elevated roles, or permissive default tokens.
- **idle-agent**: no runs in the window.
- **embedded-credential**: a literal credential in an MCP config.

## How usage is judged

Neither platform logs which permission each run exercised, so usage is inferred from the steps and jobs that ran and from visible side effects such as pull requests opened by a bot.

- **Used**: a run executed something that needs the grant, or its effect was seen.
- **Possibly used**: a run had the grant and the evidence cannot rule use out.
- **Unused**: history is complete and nothing that ran could have used it.
- **Unknown**: history is missing or incomplete.

Proposals are generated only from complete history. Grants with uncertain use are kept. The exception is GitLab variables a job never references: isolating them is proposed as an *inferred* change, and the runs that could be affected are listed.

## Tokens

Use read-only credentials. Anything the token cannot read is listed as a data gap in the report.

**GitHub.** A fine-grained token with read access to Contents, Metadata, Actions, Secrets, Environments, Issues, and Pull requests, plus the organization permissions Administration and Copilot agent settings. Listing installed apps requires an organization owner. A classic token needs `repo` and `read:org`.

**GitLab.** A token with `read_api`. Project variables need the Maintainer role and group variables need Owner. `--all` needs a GitLab administrator, who can read every project, group, and instance CI/CD variable. Duo data comes from experimental GraphQL fields; if they are unavailable, that is recorded as a gap.

## Handling of secrets

GitLab's API returns CI/CD variable values. The collector discards them immediately and keeps only names and flags. MCP configs are reduced to names and targets, and common token formats in config files are redacted. Snapshots and reports still describe your infrastructure, so store them accordingly.

## Limits

- Agents are recognized from a catalog. An agent hidden inside a custom binary or an unknown action is missed.
- Only the default branch is inspected.
- The reach of a personal access token is unknown unless a GitLab project or group token has a matching name.
- Laptop agents and user-authorized OAuth apps are out of scope.
- An agent with no findings has not been certified safe.

## Contributing

- `src/catalog.js`: recognized actions, CLIs, images, apps, and templates. Most additions go here.
- `src/github/`, `src/gitlab/`: collection and analysis per platform.
- `src/review.js`, `src/propose.js`: shared findings and proposals.
- `src/report/`: HTML and SARIF output.

Run `npm test`. After editing `scripts/make-demo.js`, run `node scripts/make-demo.js`.
