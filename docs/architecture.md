# Architecture

agent-access-review turns a GitHub organization or GitLab group into a review packet for each AI agent. It reads configuration and history. It does not change settings.

## Flow

1. **Collect.** `src/github/collect.js` or `src/gitlab/collect.js` reads repositories, agent configuration, secret *names*, and recent runs. A local scan in `src/local.js` reads a checkout and records that history is unavailable.
2. **Analyze.** `src/github/analyze.js` and `src/gitlab/analyze.js` find agents from `src/catalog.js`, resolve owners, and estimate what each agent can reach.
3. **Review.** `src/review.js` turns those facts into findings. `src/propose.js` proposes a narrower policy and replays past runs against it.
4. **Report.** `src/report/` writes HTML, JSON, SARIF, and one proposal file per agent.

Snapshots are the boundary between collection and analysis. `agent-access-review report` re-analyzes a saved snapshot without calling the platform again.

## What collection keeps

- Workflow and CI files, after common token formats are redacted.
- Secret and variable names, never values. GitLab returns values; the collector drops them immediately.
- MCP configs reduced to server names, targets, and environment variable names.
- Run and job conclusions, used only to judge whether a grant was exercised.

Anything the token cannot read becomes a data gap. The report lists those gaps. A missing endpoint on GitHub Enterprise Server is a gap, not a silent omission.

## How agents are recognized

An agent is a catalog match: a known action, a non-interactive CLI invocation, a known image, an installed AI GitHub App, Copilot, or a GitLab Duo flow. A reusable GitHub workflow is reviewed through the workflow that calls it. If GitLab cannot return a merged CI configuration, includes are followed, including files in other projects the token can read.

## Usage

Neither platform logs which permission a run used. Usage is inferred from the steps that ran and from visible side effects. Incomplete history never produces an "unused" conclusion or a proposal.

## Safety properties

- The HTTP client allows GET, and POST only for GraphQL queries. Credentials are not sent to another origin.
- Proposals are written to files. Nothing is applied.
- An agent with no findings has not been certified safe.
