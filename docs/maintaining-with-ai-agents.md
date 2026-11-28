# Letting AI agents maintain an open-source project: what worked

*November 2026*

One person maintains metabase-mcp, an MCP server published to npm, Docker and the MCP registry, with three scheduled Claude agents and a set of deterministic GitHub rules. Low-risk changes now reach `main` with no human involved; anything that ships to users or changes code still waits for a person. Here are six lessons from setting it up in November 2026.

## The setup

```mermaid
flowchart TD
  R["Claude routines<br/>daily upstream watch, weekly triage, monthly health"] --> G
  D["Dependabot<br/>grouped by risk tier"] --> G
  P["Maintainer and contributors"] --> G
  G{{"Gate: eligibility script, run from main<br/>judges the diff, not the author"}} -->|eligible| C["Required checks<br/>unit tests, Docker build, e2e on real Metabase"]
  G -->|not eligible| H["Human review<br/>releases, majors, any code change"]
  C -->|auto-merge| M["main"]
  H -->|human merges| M
  M -->|"release PR, human merges"| PUB["Publish: npm, Docker image, MCP registry"]
```

The agents are scheduled Claude Code routines: a daily upstream-release watch, a weekly triage and a monthly health report. They only open issues, comments and PRs, and their PRs enter the same gate as Dependabot's and a human's.

## 1. Agents propose, deterministic gates decide

The agents post as the owner's GitHub account, so GitHub can't tell their PRs from mine, and merge rights can't depend on who wrote a PR. A short script ([`auto-merge-eligible.sh`](../.github/scripts/auto-merge-eligible.sh)) decides instead, from what the diff contains. An agent's version bump qualifies only if it changes exactly one line of one file and both lines match a strict version pattern. The script runs from `main` (`pull_request_target`, see [`auto-merge.yml`](../.github/workflows/auto-merge.yml)), so a PR can't edit its own rules, and it stamps the exact commit it approved. Before going live it was run against past PRs and sorted every one correctly.

## 2. Test against the real system

Over 500 mocked tests were green while two shipped bugs broke real users: a delete that returns an empty 204 body, and a parameter shape the mock accepted but Metabase rejected. Mocks encode your assumptions, so they can't catch a wrong one. An end-to-end suite ([`tests/e2e/`](../tests/e2e/)) now drives the built server against real Metabase containers (oldest supported, current LTS, latest) every night and on every PR, and it is a required check. That is what makes auto-merge safe.

## 3. Tier the risk; keep irreversible steps human

| Merges automatically | Waits for a human |
| --- | --- |
| Dev-dependency minor/patch | Release PRs (publish to npm, Docker, registry) |
| Runtime-dependency patch, with e2e passing | Every major version |
| GitHub Actions minor/patch, unless it touches the publish workflow | Any code change, from anyone |
| An agent's one-line upstream version bump | |

Split dependency groups by update type, or one major blocks every safe update grouped with it.

## 4. Everything an agent reads is untrusted

Issues, logs and web pages are written by strangers and can carry injected instructions. The prompts say so, but the real defence is design: even a manipulated agent can only get one narrow diff shape auto-merged. Where an agent-edited value reaches a shell command, the pattern allows digits and dots only. The residual risk is that the agents hold the owner's credentials; narrow tasks and log review cover it.

## 5. The plumbing fails silently

The AI was rarely the problem. Most stalls came from platform details that produce no error:

- Merges made with GitHub's built-in token don't trigger other workflows, so release tooling never saw them. Use a dedicated token.
- Dependabot-triggered runs can't read normal secrets, so auto-merge is enabled from a separate scheduled job.
- A skipped required job counts as passing. Gate on an always-running summary job.
- "Branch must be up to date" without a merge queue leaves PRs stuck behind; something has to update them.

## 6. Verify outcomes, not reports

An agent's summary is a claim. Every routine has a run log, and a maintenance-log issue gets a note each week. After a release, check the registries, not the job status. When the first auto-merge looked too fast, the check-run timestamps showed the last required check had finished three seconds before the merge.

## Results

In twelve days: six releases through the automated pipeline (v1.6.0 to v2.0.1), nightly e2e green across three Metabase versions, a daily agent that opens a PR only when upstream moves, and on Nov 27 the first PRs merged with no human involved. What's left by hand: shipping releases, majors and code review.

## If you want to try this

1. Automate releases first.
2. Add one end-to-end test against the real dependency and make it required.
3. Write merge rules as a script keyed on the diff, and test it on past PRs.
4. Run the gate from the base branch and pin approval to a commit.
5. Give agents narrow scheduled jobs; they propose, never merge.
6. Keep publishing, majors and code changes human.
