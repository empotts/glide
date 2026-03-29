# Glide

Glide is a local daemon that uses GitHub Projects, issues, and pull requests as the UI for AI-assisted project work. It watches one shared GitHub Project, routes each item to the right local repo checkout, runs planning when work moves to `Ready`, and starts coding when work moves to `In progress`.

## Workflow

- Move an issue to `Ready`: Glide generates a plan and posts it on the issue.
- Move that issue to `In progress`: Glide starts local development with `codex`.
- When coding finishes: Glide opens or updates a PR that is ready for review. You move the card to `In review` yourself.
- Add issue comments, PR comments, or review comments: Glide can pick up feedback and do another coding pass.

GitHub stays the source of truth. Glide stores only local runtime state and local repo mappings.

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

Glide needs a local checkout for each target repo because:

- `codex` runs inside the repo locally.
- git worktrees are created locally.
- commits and pushes happen from the local checkout.

The new setup wizard helps discover or clone those repos so you do not have to hand-write every path.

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
- ask for a base directory to scan for local repos
- auto-detect matching local checkouts when possible
- optionally clone missing repos with `gh repo clone`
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
      "localPath": "/Users/ethanpotts/Documents/GitHub/velorank"
    },
    {
      "owner": "empotts",
      "repo": "glide",
      "localPath": "/Users/ethanpotts/Documents/GitHub/glide"
    }
  ],
  "allowedUsers": ["empotts"]
}
```

The file stores:

- the single watched project
- explicit repo-to-local-path mappings
- optional allowed GitHub usernames

## Environment overrides

Environment variables are now runtime overrides, not the primary setup path.

Supported overrides:

- `GLIDE_CONFIG_PATH`
- `GLIDE_POLL_INTERVAL_SECONDS`
- `GLIDE_STATE_PATH`
- `GLIDE_WORKTREES_ROOT`
- `GLIDE_ALLOWED_USERS`
- `GLIDE_CODEX_MODEL`
- `GLIDE_CODEX_PROFILE`
- `GLIDE_CODEX_REASONING_EFFORT`
- `GLIDE_CODEX_SEARCH=1`

Glide defaults to `gpt-5.3-codex` with `medium` reasoning effort unless you override it.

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

If Glide skips work for a repo, it usually means that repo is on the board but missing from the generated config file or points at the wrong local checkout.

If Glide behaves oddly after a workflow change, deleting [`.glide/runtime.json`](/Users/ethanpotts/Documents/GitHub/glide/.glide/runtime.json) is a safe local reset.

Dirty target repos are okay because Glide works in per-issue worktrees, but each configured `localPath` still needs to be a valid checkout of the matching GitHub repo.
