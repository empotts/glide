# Glide

Glide is a local daemon that uses GitHub Projects, issues, and pull requests as the UI for AI-assisted project work. It watches one shared GitHub Project, routes each item to the right local repo checkout, runs planning when work moves to `Ready`, and starts coding when work moves to `In progress`.

## Workflow

- Move an issue to `Ready`: Glide generates a plan and posts it on the issue.
- Move that issue to `In progress`: Glide starts local development with `codex`.
- When coding finishes: Glide opens or updates a PR that is ready for review. You move the card to `In review` yourself.
- Add issue comments, PR comments, or review comments: Glide can pick up feedback and do another coding pass.

GitHub stays the source of truth. Glide stores only local runtime state and local repo mappings.

Glide also reads `WORKFLOW.md` (YAML front matter + prompt body) for orchestration policy and runner prompt context.

## Where to leave feedback

Use the GitHub issue for planning feedback:

- When Glide posts the plan on the issue, reply on that issue thread.
- Use `/glide revise <instruction>` on the issue to ask Glide to update the plan.
- General issue comments from allowed users are also included as coding feedback once work starts.

Use the open PR for implementation feedback:

- Leave top-level PR comments on the open PR when you want follow-up changes after the first coding pass.
- Leave inline review comments on changed files when you want Glide to address specific code-level feedback.
- Glide reads both PR conversation comments and PR review comments from open PRs and can queue another coding run from them.
- If you close a PR without merging it, Glide detaches that PR from the run. To restart from planning, move the ticket back to `Ready`.

## Why local repo paths still matter

Glide still needs a local checkout for each target repo because:

- `codex` runs inside the repo locally.
- git worktrees are created locally.
- commits and pushes happen from the local checkout.

The difference now is that Glide manages those automation checkouts itself under `.glide/repos`, so your normal day-to-day clones stay independent.

## Prerequisites

Install and log into:

- `gh`
- `codex`
- git

Then grant GitHub Project access:

```bash
gh auth refresh -s project
```

## First Run

1. Install dependencies:

```bash
pnpm install
```

2. Run the interactive setup wizard:

```bash
pnpm run setup
```

The wizard will:

- verify `gh` auth and project scope
- ask for the watched project owner and project number
- inspect the board and list repos currently on it
- create or reuse isolated automation clones under `.glide/repos/<owner>/<repo>`
- rewrite existing repo mappings to those managed clones
- remove old Glide-managed worktrees from previously shared manual clones when they live under `.glide/worktrees`
- write [`.glide/config.json`](/Users/ethanpotts/Documents/GitHub/glide/.glide/config.json)

3. Review the generated config file if you want to confirm the repo mappings.

4. Validate the runtime setup:

```bash
pnpm run doctor
```

5. Run one sync pass:

```bash
pnpm run sync
```

6. Start the daemon:

```bash
pnpm run dev
```

## Config

Glide now treats [`.glide/config.json`](/Users/ethanpotts/Documents/GitHub/glide/.glide/config.json) as the primary config source.

Example:

```json
{
  "projectOwner": "empotts",
  "projectNumber": 1,
  "repos": [
    {
      "owner": "empotts",
      "repo": "velorank",
      "localPath": "/Users/ethanpotts/Documents/GitHub/glide/.glide/repos/empotts/velorank"
    },
    {
      "owner": "empotts",
      "repo": "glide",
      "localPath": "/Users/ethanpotts/Documents/GitHub/glide/.glide/repos/empotts/glide"
    }
  ],
  "allowedUsers": ["empotts"],
  "runtime": {
    "workflowPath": "/Users/ethanpotts/Documents/GitHub/glide/WORKFLOW.md",
    "pollIntervalSeconds": 60,
    "statePath": "/Users/ethanpotts/Documents/GitHub/glide/.glide/runtime.json",
    "reposRoot": "/Users/ethanpotts/Documents/GitHub/glide/.glide/repos",
    "worktreesRoot": "/Users/ethanpotts/Documents/GitHub/glide/.glide/worktrees",
    "maxConcurrency": 1,
    "retryBaseDelaySeconds": 30,
    "retryMaxDelaySeconds": 900,
    "retryMaxAttempts": 5,
    "codexModel": "gpt-5.3-codex",
    "codexReasoningEffort": "medium",
    "codexSearch": false,
    "statusPolicy": {
      "ready": "Ready",
      "inProgress": "In Progress",
      "inReview": "In Review",
      "done": "Done",
      "blocked": "Blocked"
    },
    "commandPolicy": {
      "close": "/glide close",
      "revise": "/glide revise",
      "pause": "/glide pause",
      "resume": "/glide resume",
      "retry": "/glide retry"
    }
  }
}
```

The file stores:

- the single watched project
- explicit repo-to-automation-checkout mappings
- optional allowed GitHub usernames
- runtime defaults (polling, retries, status/command policy, model/profile, local paths)

By default, Glide keeps:

- automation repo parents in `.glide/repos`
- issue worktrees in `.glide/worktrees`

Those isolated automation clones still push branches and PR updates to the original GitHub repo. Your manual local clones are not part of Glide's worktree graph, so you can check out the same `codex/*` branches locally when you want to test or make follow-up commits yourself.

## WORKFLOW.md

Use `WORKFLOW.md` for orchestration + prompt policy.

Example:

```md
---
orchestrator.poll_interval_seconds: 60
orchestrator.max_concurrency: 2
orchestrator.retry_base_delay_seconds: 30
orchestrator.retry_max_delay_seconds: 900
orchestrator.retry_max_attempts: 5
policy.status.ready: Ready
policy.status.in_progress: In Progress
policy.status.in_review: In Review
policy.status.done: Done
policy.status.blocked: Blocked
policy.command.close: /glide close
policy.command.revise: /glide revise
policy.command.pause: /glide pause
policy.command.resume: /glide resume
policy.command.retry: /glide retry
---
You are the implementation runner.
Mode: {{mode}}
Issue: {{issue.identifier}}
Title: {{issue.title}}
URL: {{issue.url}}
Body:
{{issue.body}}
Plan:
{{plan}}
Feedback:
{{feedback}}
```

## Environment overrides

Environment variables are optional runtime overrides. Prefer keeping stable defaults in `.glide/config.json`.

Supported overrides:

- `GLIDE_CONFIG_PATH`
- `GLIDE_POLL_INTERVAL_SECONDS`
- `GLIDE_STATE_PATH`
- `GLIDE_REPOS_ROOT`
- `GLIDE_WORKTREES_ROOT`
- `GLIDE_ALLOWED_USERS`
- `GLIDE_MAX_CONCURRENCY`
- `GLIDE_RETRY_BASE_DELAY_SECONDS`
- `GLIDE_RETRY_MAX_DELAY_SECONDS`
- `GLIDE_RETRY_MAX_ATTEMPTS`
- `GLIDE_STATUS_READY`
- `GLIDE_STATUS_IN_PROGRESS`
- `GLIDE_STATUS_IN_REVIEW`
- `GLIDE_STATUS_DONE`
- `GLIDE_STATUS_BLOCKED`
- `GLIDE_COMMAND_CLOSE`
- `GLIDE_COMMAND_REVISE`
- `GLIDE_COMMAND_PAUSE`
- `GLIDE_COMMAND_RESUME`
- `GLIDE_COMMAND_RETRY`
- `GLIDE_CODEX_MODEL`
- `GLIDE_CODEX_PROFILE`
- `GLIDE_CODEX_REASONING_EFFORT`
- `GLIDE_CODEX_SEARCH=1`

Glide defaults to `gpt-5.3-codex` with `medium` reasoning effort unless overridden by config or env.

Legacy fallback is still supported if no config file exists:

- `GLIDE_PROJECT_JSON`
- `GLIDE_PROJECTS_JSON`

## Commands

```bash
pnpm run setup
pnpm run doctor
pnpm run sync
pnpm run dev
```

After build:

```bash
pnpm build
node dist/index.js setup
node dist/index.js doctor
node dist/index.js sync
node dist/index.js daemon
node dist/index.js replay owner/repo#123
```

## Project requirements

Your Project `Status` field should include:

- `Ready`
- `In progress`
- `In review`
- `Done`

`Blocked` is optional. Glide will recognize it if you use it, but it is not required for setup to pass.

## Issue commands

Use these in the issue thread:

- `/glide close`
- `/glide revise <instruction>`
- `/glide pause`
- `/glide resume`
- `/glide retry`

Planning edits belong on the issue thread, not the PR.

`/glide close` closes the linked PR, moves the Project item back to `Ready`, and lets Glide start a fresh planning pass from there.

Implementation edits after a PR exists can be left either:

- as normal comments on the PR conversation
- as inline review comments on the PR diff

## Troubleshooting

Missing project scope:

```bash
gh auth refresh -s project
```

Inspect the current setup:

```bash
pnpm run doctor
```

Run the wizard again to rewrite config:

```bash
pnpm run setup
```

If Glide skips work for a repo, it usually means that repo is on the board but missing from the generated config file or points at the wrong automation checkout under `.glide/repos`.

If Glide behaves oddly after a workflow change, deleting [`.glide/runtime.json`](/Users/ethanpotts/Documents/GitHub/glide/.glide/runtime.json) is a safe local reset.

Dirty manual repos are okay because Glide works in isolated automation clones plus per-issue worktrees. Each configured `localPath` should point to a valid Glide-managed checkout of the matching GitHub repo.
