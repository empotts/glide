# Symphony Migration Status (Draft v1)

This document tracks Glide's migration to the Symphony Service Specification.

## Completed in this iteration

- Added a `WORKFLOW.md` loader with YAML front matter parsing and prompt body extraction (`src/workflow.ts`).
- Added typed workflow-driven runtime knobs in config loading:
  - `orchestrator.poll_interval_seconds`
  - `orchestrator.max_concurrency`
  - `orchestrator.retry_base_delay_seconds`
  - `orchestrator.retry_max_delay_seconds`
- Added structured JSON logging for `sync` and `daemon` lifecycle events (`src/logger.ts`, `src/index.ts`).
- Added tests for workflow parsing and config defaults/overrides (`src/workflow.test.ts`, `src/config.test.ts`).
- Refactored orchestrator runtime state to support:
  - bounded coding concurrency slots (`activeCodingIssueKeys`)
  - retry queue (`retryQueue`) with exponential backoff scheduling
  - due-retry activation on sync ticks
- Added coding scheduler behavior to run up to `maxConcurrency` queued issues per sync cycle.
- Added reconciliation cleanup that removes pending/retry work for terminal or missing tracker items.
- Added tests for `maxConcurrency` dispatch and retry/backoff activation (`src/engine.test.ts`).
- Added workflow prompt template propagation into the Codex runner (`src/config.ts`, `src/codex.ts`, `src/index.ts`).
- Added a normalized issue representation on run records (`normalizedIssue`) and runtime mapping from tracker issues (`src/types.ts`, `src/engine.ts`).
- Added orchestrator per-issue structured events with sink wiring to structured logger (`src/engine.ts`, `src/index.ts`), including:
  - planning requested/completed
  - queue transitions
  - coding started/completed/failed
  - retry scheduled/activated
  - reconciliation terminal/missing handling
- Replaced hardcoded lifecycle status names in orchestrator logic with workflow-driven status policy (`policy.status.*`) loaded into `config.statusPolicy`.
- Added workflow-driven retry exhaustion policy (`orchestrator.retry_max_attempts`) and explicit `run.retry.exhausted` event emission in the orchestrator.
- Added workflow-driven command policy (`policy.command.*`) for issue command parsing and rendered command instructions.
- Added stop-request semantics for ineligible runs:
  - queued runs are skipped when no longer eligible
  - active runs can be marked `stopRequested` and exit before implementation steps
  - stop paths avoid scheduling retries and emit stop-related orchestration events
- Promoted normalized issue identity in orchestrator internals by deriving run keys from normalized issue identifiers and making `normalizedIssue` mandatory on run records.
- Added runtime-state migration/backfill for legacy run records missing `normalizedIssue`.
- Updated agent runner contract (`CodexPort`) to consume `NormalizedIssue` as the primary planning/implementation input.
- Updated GitHub snapshot adapter to emit `normalizedIssue` on project items, and updated engine snapshot ingestion to use normalized issues as the primary item identity.
- Enriched GitHub adapter normalized issues with:
  - labels from issue labels
  - priority inferred from project `Priority` field values (supports P0/P1/P2/P3 and critical/high/medium/low)

## Requirement-by-requirement gap summary

### 1) WORKFLOW.md-driven policy and configuration

- Status: **Near complete**.
- Evidence:
  - `src/workflow.ts` parses front matter and prompt body.
  - `src/config.ts` reads workflow keys for runtime settings.
  - Workflow prompt template is now loaded and injected into plan/implement Codex prompts.
  - Status lifecycle policy (`ready`, `in_progress`, `in_review`, `done`, `blocked`) is now read from workflow config and applied by orchestration logic.
  - Command policy (`close`, `revise`, `pause`, `resume`, `retry`) is now read from workflow config and used in parser + comment rendering.
- Remaining:
  - None in this category for current GitHub adapter path.

### 2) Orchestrator poll/dispatch/retry/reconciliation with bounded concurrency

- Status: **Mostly complete in current GitHub adapter shape**.
- Evidence:
  - Existing polling loop and dispatch in `src/index.ts` + `src/engine.ts`.
  - `src/engine.ts` now dispatches up to `maxConcurrency` runs per sync.
  - Retry queue with exponential backoff uses `retry_base_delay_seconds` and `retry_max_delay_seconds`.
  - Retry exhaustion now enforced by configurable `retry_max_attempts`.
  - Reconciliation removes terminal/missing items from pending and retry queues.
- Remaining:
  - Reconciliation/stop behavior is still tied to GitHub Project statuses; needs tracker-agnostic policy for Symphony portability.
  - Process termination guarantees still depend on local process behavior; orchestrator now issues `AbortSignal` cancellation for in-flight Codex runs when eligibility changes.

### 3) Per-issue isolated workspace lifecycle

- Status: **Mostly complete for current GitHub implementation**.
- Evidence:
  - Worktree preparation and naming in `src/git.ts`.
- Remaining:
  - Add explicit workspace lifecycle hooks and startup cleanup semantics aligned with Symphony.

### 4) Normalized issue domain model

- Status: **Mostly complete**.
- Evidence:
  - `normalizedIssue` now exists on run records with Symphony-aligned fields (`id`, `identifier`, `title`, `description`, `state`, `branch_name`, `url`, `labels`, `priority`).
  - `normalizedIssue` is now mandatory on `RunRecord`.
  - Orchestrator run keys are derived from normalized issue identifiers.
  - `StateStore` backfills `normalizedIssue` for legacy runtime state.
  - `ProjectItemSnapshot` now carries adapter-produced `normalizedIssue`, and engine prefers this normalized value during sync/reconciliation.
- Remaining:
  - Expand tracker-native enrichment beyond GitHub where additional adapters are introduced.

### 5) Agent runner integration

- Status: **Complete (current scope)**.
- Evidence:
  - Codex plan/implement calls and worktree execution remain in place.
  - Agent runner interface now takes normalized issue objects instead of GitHub issue refs.
  - Runner lifecycle session events are emitted (`start`, `stdout`, `complete`, `cancelled`, `error`) through `RunnerOptions.onEvent`.
  - In-flight cancellation is propagated through `AbortSignal` from orchestrator to runner execution.
- Remaining:
  - None for current local-runner architecture.

### 6) Structured observability

- Status: **Complete (current scope)**.
- Evidence:
  - JSON structured logs for daemon/sync event boundaries.
  - Engine-level per-issue lifecycle events now emitted as structured records through a sink.
  - Runner session lifecycle events are forwarded into orchestrator structured logs.
- Remaining:
  - None for current logging model.

## Next migration steps

1. Maintain conformance as new tracker adapters are introduced by preserving normalized issue + policy + observability contracts.
