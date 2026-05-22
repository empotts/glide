import type {
  CodexPort,
  GitHubPort,
  GitPort,
  GlideConfig,
  IssueComment,
  IssueRef,
  NormalizedIssue,
  OrchestratorEventSink,
  ProjectItemSnapshot,
  RepoMapping,
  RunRecord,
  RuntimeState,
  RunnerEvent,
  RunnerOptions,
  SyncSummary
} from "./types.js";
import { nowIso, parseCommand, repoKey, statusMatches } from "./util.js";

function maxCommentId(comments: IssueComment[]) {
  return comments.reduce((max, comment) => Math.max(max, comment.id), 0);
}

function renderPlanComment(
  planBody: string,
  commandPolicy: {
    close: string;
    revise: string;
    pause: string;
    resume: string;
    retry: string;
  }
) {
  return [
    "## Glide Plan",
    "",
    planBody,
    "",
    "Commands:",
    `- \`${commandPolicy.close}\``,
    `- \`${commandPolicy.revise} <instruction>\``,
    `- \`${commandPolicy.pause}\``,
    `- \`${commandPolicy.resume}\``,
    `- \`${commandPolicy.retry}\``
  ].join("\n");
}

function renderIssueCompletionComment(summary: string, prUrl: string) {
  return [
    "## Glide Update",
    "",
    "Coding run completed and a draft PR is ready for review.",
    "",
    `PR: ${prUrl}`,
    "",
    summary
  ].join("\n");
}

function renderPrComment(
  issue: IssueRef,
  summary: string,
  commandPolicy: {
    close: string;
    revise: string;
    pause: string;
    resume: string;
    retry: string;
  }
) {
  return [
    `Linked issue: ${issue.url}`,
    "",
    "## Glide Summary",
    "",
    summary,
    "",
    "## Glide Commands",
    "",
    "Run these on the linked issue thread:",
    `- \`${commandPolicy.close}\``,
    `- \`${commandPolicy.revise} <instruction>\``,
    `- \`${commandPolicy.pause}\``,
    `- \`${commandPolicy.resume}\``,
    `- \`${commandPolicy.retry}\``,
    "",
    "PR feedback also works here:",
    "- Leave a normal PR comment for follow-up work",
    "- Leave inline review comments on the diff for targeted fixes"
  ].join("\n");
}

function summarizeFeedback(feedback: string[]) {
  if (!feedback.length) {
    return "";
  }

  return `\n\nRecent feedback being addressed:\n${feedback.map((entry) => `- ${entry}`).join("\n")}`;
}

function findLatestPlanCommentId(comments: IssueComment[]) {
  const planComments = comments.filter((comment) => comment.body.startsWith("## Glide Plan"));
  return planComments.length ? planComments[planComments.length - 1].id : undefined;
}

function toEpochMs(value: string | undefined) {
  if (!value) return 0;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function runIdentifier(run: RunRecord) {
  return run.normalizedIssue.identifier;
}

function projectItemNormalizedIssue(item: ProjectItemSnapshot): NormalizedIssue | null {
  return item.normalizedIssue ?? null;
}

class StopRequestedError extends Error {}

export class GlideEngine {
  constructor(
    private readonly config: GlideConfig,
    private readonly github: GitHubPort,
    private readonly codex: CodexPort,
    private readonly git: GitPort,
    private readonly eventSink?: OrchestratorEventSink
  ) {}

  private emit(event: string, message: string, details: Record<string, unknown> = {}) {
    this.eventSink?.({ event, message, ...details });
  }

  private runnerOptions(issueKey: string, signal?: AbortSignal): RunnerOptions {
    return {
      signal,
      onEvent: (event: RunnerEvent) => {
        this.emit("runner.event", "Runner lifecycle event", {
          issueKey,
          runnerType: event.type,
          runnerSessionId: event.sessionId,
          runnerMessage: event.message ?? null
        });
      }
    };
  }

  private statusReady(value: string) {
    return statusMatches(value, this.config.statusPolicy.ready);
  }

  private statusInProgress(value: string) {
    return statusMatches(value, this.config.statusPolicy.inProgress);
  }

  private statusDone(value: string) {
    return statusMatches(value, this.config.statusPolicy.done);
  }

  private statusBlocked(value: string) {
    return statusMatches(value, this.config.statusPolicy.blocked);
  }

  private statusInReview(value: string) {
    return statusMatches(value, this.config.statusPolicy.inReview);
  }

  private isCodingEligibleStatus(value: string) {
    return this.statusInProgress(value) || this.statusInReview(value);
  }

  private statusForIssue(snapshot: { items: ProjectItemSnapshot[] }, issueIdentifier: string): string | null {
    for (const item of snapshot.items) {
      const normalizedIssue = projectItemNormalizedIssue(item);
      if (normalizedIssue?.identifier === issueIdentifier) {
        return item.status;
      }
    }
    return null;
  }

  private startEligibilityAbortMonitor(run: RunRecord, abortController: AbortController) {
    const intervalMs = Math.max(3000, Math.min(this.config.pollIntervalSeconds * 1000, 15000));
    const timer = setInterval(async () => {
      try {
        const snapshot = await this.github.fetchProjectSnapshot(this.config.project);
        const status = this.statusForIssue(snapshot, run.normalizedIssue.identifier);
        if (!status || !this.isCodingEligibleStatus(status)) {
          run.stopRequested = true;
          run.stopReason = status
            ? `In-flight run became ineligible (status: ${status})`
            : "In-flight run issue missing from tracker snapshot";
          abortController.abort();
          this.emit("run.stop.requested", "Aborting in-flight run due to ineligible tracker state", {
            issueKey: run.normalizedIssue.identifier,
            status: status ?? null
          });
          clearInterval(timer);
        }
      } catch {
        // Ignore transient monitor failures; next tick may recover.
      }
    }, intervalMs);

    return () => clearInterval(timer);
  }

  async doctor() {
    const checks = [
      ...(await this.github.doctor()),
      ...(await this.codex.doctor()),
      ...(await this.git.doctor(this.config.project.repos))
    ];

    const lines = checks.map((check) => `${check.ok ? "OK" : "FAIL"}  ${check.name}: ${check.detail}`);
    const ok = checks.every((check) => check.ok);

    return { ok, lines };
  }

  async setup() {
    const doctor = await this.doctor();
    const lines = [...doctor.lines, ""];
    let ok = doctor.ok;

    try {
      const snapshot = await this.github.fetchProjectSnapshot(this.config.project);
      const boardRepos = Array.from(
        new Set(snapshot.items.flatMap((item) => (item.issue ? [repoKey(item.issue.owner, item.issue.repo)] : [])))
      ).sort();
      const configuredRepos = this.config.project.repos.map((repo) => repoKey(repo.owner, repo.repo)).sort();
      const configuredRepoSet = new Set(configuredRepos);
      const unmappedRepos = boardRepos.filter((repo) => !configuredRepoSet.has(repo));
      const statusOptions = Object.keys(snapshot.statusOptionIds).sort();

      lines.push(
        `OK  Project access: loaded ${snapshot.projectOwner}#${snapshot.projectNumber} with ${snapshot.items.length} issue item(s).`
      );
      lines.push(`INFO  Project statuses: ${statusOptions.join(", ") || "(none found)"}`);
      lines.push(`INFO  Board repos: ${boardRepos.join(", ") || "(no issue items found)"}`);
      lines.push(`INFO  Configured repos: ${configuredRepos.join(", ") || "(none configured)"}`);

      if (unmappedRepos.length) {
        ok = false;
        lines.push(`FAIL  Unmapped repos: ${unmappedRepos.join(", ")}`);
        lines.push(`      Add them to ${this.config.configPath} before running the daemon.`);
      }

      const requiredStatuses = [
        this.config.statusPolicy.ready,
        this.config.statusPolicy.inProgress,
        this.config.statusPolicy.inReview,
        this.config.statusPolicy.done
      ];
      const missingStatuses = requiredStatuses.filter(
        (status) => !statusOptions.some((option) => statusMatches(option, status))
      );

      if (missingStatuses.length) {
        ok = false;
        lines.push(`FAIL  Missing status options: ${missingStatuses.join(", ")}`);
      }

      if (!statusOptions.some((option) => this.statusBlocked(option))) {
        lines.push(`INFO  Optional status missing: ${this.config.statusPolicy.blocked}`);
      }
    } catch (error) {
      ok = false;
      lines.push(
        `FAIL  Project access: ${error instanceof Error ? error.message : "Could not inspect the watched project."}`
      );
      lines.push("      If auth is missing scope, run `gh auth refresh -s project`.");
    }

    return { ok, lines };
  }

  async syncOnce(state: RuntimeState): Promise<{ state: RuntimeState; summary: SyncSummary }> {
    state.activeCodingIssueKeys = state.activeCodingIssueKeys ?? [];
    state.retryQueue = state.retryQueue ?? [];

    const summary: SyncSummary = {
      watchedProjects: 1,
      runsCreated: 0,
      codingQueued: 0,
      codingRunsCompleted: 0,
      failures: []
    };

    let snapshot;
    try {
      snapshot = await this.github.fetchProjectSnapshot(this.config.project);
    } catch (error) {
      summary.failures.push(
        `Failed to fetch project ${this.config.project.projectOwner}#${this.config.project.projectNumber}: ${
          error instanceof Error ? error.message : "unknown error"
        }`
      );
      return { state, summary };
    }

    this.activateDueRetries(state);

    for (const item of snapshot.items) {
      if (!item.issue) {
        continue;
      }
      const normalizedIssue = projectItemNormalizedIssue(item);
      if (!normalizedIssue) continue;

      const key = normalizedIssue.identifier;
      const previous = state.projectItems[item.projectItemId];
      state.projectItems[item.projectItemId] = {
        projectItemId: item.projectItemId,
        lastStatus: item.status,
        lastSeenAt: nowIso(),
        issueKey: key
      };

      const repo = this.findRepo(item.issue);
      if (!repo) {
        summary.failures.push(
          `Repo not configured locally for ${key}. Add ${repoKey(item.issue.owner, item.issue.repo)} to GLIDE_PROJECT_JSON.repos.`
        );
        continue;
      }

      if (!state.runs[key] && this.statusReady(item.status)) {
        try {
          this.emit("run.plan.requested", "Starting planning for ready issue", { issueKey: key, status: item.status });
          await this.startPlanning(state, item, repo);
          summary.runsCreated += 1;
        } catch (error) {
          summary.failures.push(
            `Failed to start planning for ${key}: ${error instanceof Error ? error.message : "unknown error"}`
          );
        }
      }

      let run = state.runs[key];

      if (!run && this.statusInProgress(item.status) && !this.statusInProgress(previous?.lastStatus ?? "")) {
        try {
          this.emit("run.plan.bootstrap", "Bootstrapping planning from In Progress transition", {
            issueKey: key,
            previousStatus: previous?.lastStatus ?? null,
            status: item.status
          });
          await this.startPlanning(state, item, repo);
          summary.runsCreated += 1;
          run = state.runs[key];
        } catch (error) {
          summary.failures.push(
            `Failed to bootstrap planning for ${key}: ${
              error instanceof Error ? error.message : "unknown error"
            }`
          );
        }
      }

      if (run) {
        run.normalizedIssue = normalizedIssue;
        try {
          const delta = await this.processInputs(state, run, item);
          summary.codingQueued += delta.codingQueued;
          run = state.runs[key];
        } catch (error) {
          summary.failures.push(
            `Failed to process inputs for ${key}: ${
              error instanceof Error ? error.message : "unknown error"
            }`
          );
        }
      }

      if (
        run &&
        run.needsReplanOnReady &&
        this.statusReady(item.status) &&
        !this.statusReady(previous?.lastStatus ?? "")
      ) {
        try {
          await this.startPlanning(state, item, repo);
          summary.runsCreated += 1;
          run = state.runs[key];
        } catch (error) {
          summary.failures.push(
            `Failed to restart planning for ${key}: ${error instanceof Error ? error.message : "unknown error"}`
          );
        }
      }

      if (
        run &&
        this.statusInProgress(item.status) &&
        !this.statusInProgress(previous?.lastStatus ?? "") &&
        run.phase !== "paused" &&
        !run.needsReplanOnReady
      ) {
        const runId = runIdentifier(run);
        if (!state.pendingCodingQueue.includes(runId)) {
          state.pendingCodingQueue.push(runId);
          this.emit("run.queued", "Queued run for coding", { issueKey: runId, phase: run.phase });
          summary.codingQueued += 1;
        }
      }
    }

    const currentIssueKeys = new Set(snapshot.items.flatMap((item) => {
      const normalizedIssue = projectItemNormalizedIssue(item);
      return normalizedIssue ? [normalizedIssue.identifier] : [];
    }));
    const statusByIssue = new Map(
      snapshot.items
        .map((item) => {
          const normalizedIssue = projectItemNormalizedIssue(item);
          return normalizedIssue ? ([normalizedIssue.identifier, item.status] as const) : null;
        })
        .filter(Boolean) as Array<readonly [string, string]>
    );
    state.pendingCodingQueue = state.pendingCodingQueue.filter((key) => currentIssueKeys.has(key));
    this.reconcileTerminalRuns(state, snapshot.items);
    this.requestStopForIneligibleRuns(state, statusByIssue);

    const availableSlots = Math.max(0, this.config.maxConcurrency - state.activeCodingIssueKeys.length);
    if (availableSlots > 0 && state.pendingCodingQueue.length > 0) {
      const nextIssueKeys = state.pendingCodingQueue
        .filter((key) => Boolean(state.runs[key]))
        .filter((key) => {
          const run = state.runs[key];
          const status = statusByIssue.get(key);
          if (!run || !status || run.phase === "paused" || run.stopRequested || !this.isCodingEligibleStatus(status)) {
            state.pendingCodingQueue = state.pendingCodingQueue.filter((queuedKey) => queuedKey !== key);
            if (run) {
              run.stopRequested = true;
              run.stopReason = status
                ? `Issue became ineligible for coding (status: ${status})`
                : "Issue missing from tracker snapshot";
              run.phase = "idle";
              run.updatedAt = nowIso();
            }
            this.emit("run.stop.requested", "Skipped queued run because it is no longer eligible", {
              issueKey: key,
              status: status ?? null
            });
            return false;
          }
          return true;
        })
        .slice(0, availableSlots);
      const settled = await Promise.allSettled(nextIssueKeys.map((nextIssueKey) => this.startCoding(state, nextIssueKey)));
      for (let index = 0; index < settled.length; index += 1) {
        const result = settled[index];
        const nextIssueKey = nextIssueKeys[index];
        if (result.status === "fulfilled") {
          this.emit("run.coding.completed", "Coding run completed", { issueKey: nextIssueKey });
          summary.codingRunsCompleted += 1;
          continue;
        }
        const reason = result.reason;
        summary.failures.push(
          `Failed to run coding for ${nextIssueKey}: ${reason instanceof Error ? reason.message : "unknown error"}`
        );
      }
    }

    return { state, summary };
  }

  async replayIssue(state: RuntimeState, rawIssueKey: string) {
    const run = state.runs[rawIssueKey];
    if (!run) {
      throw new Error(`No known run for ${rawIssueKey}.`);
    }

    const item: ProjectItemSnapshot = {
      projectItemId: run.projectItemId,
      projectId: run.projectId,
      statusFieldId: run.statusFieldId,
      statusOptionIds: run.statusOptionIds,
      status: this.config.statusPolicy.inProgress,
      normalizedIssue: {
        ...run.normalizedIssue,
        state: this.config.statusPolicy.inProgress
      },
      issue: run.issue
    };

    await this.processInputs(state, run, item);

    if ((state.activeCodingIssueKeys?.length ?? 0) < this.config.maxConcurrency && state.pendingCodingQueue.includes(rawIssueKey)) {
      await this.startCoding(state, rawIssueKey);
    }

    return state;
  }

  private async startPlanning(state: RuntimeState, item: ProjectItemSnapshot, repo: RepoMapping) {
    if (!item.issue) {
      return;
    }
    const normalizedIssue = projectItemNormalizedIssue(item);
    if (!normalizedIssue) return;

    const comments = await this.github.listIssueComments(item.issue);
    const planBody = await this.codex.generatePlan(normalizedIssue, repo.localPath, this.runnerOptions(normalizedIssue.identifier));
    const planCommentId = await this.github.postIssueComment(item.issue, renderPlanComment(planBody, this.config.commandPolicy));
    const key = normalizedIssue.identifier;

    state.runs[key] = {
      issueKey: key,
      issue: item.issue,
      normalizedIssue,
      projectItemId: item.projectItemId,
      projectId: item.projectId,
      statusFieldId: item.statusFieldId,
      statusOptionIds: item.statusOptionIds,
      phase: "planned",
      planBody,
      planCommentId,
      needsReplanOnReady: false,
      lastProcessedIssueCommentId: maxCommentId(comments),
      lastProcessedPrCommentId: 0,
      lastProcessedReviewCommentId: 0,
      updatedAt: nowIso()
    };
    this.emit("run.planned", "Plan generated and run created", { issueKey: key, phase: "planned" });
  }

  private async processInputs(
    state: RuntimeState,
    run: RunRecord,
    item: ProjectItemSnapshot
  ): Promise<{ codingQueued: number }> {
    const comments = await this.github.listIssueComments(run.issue);
    let codingQueued = 0;

    for (const comment of comments) {
      if (comment.id <= run.lastProcessedIssueCommentId) {
        continue;
      }

      run.lastProcessedIssueCommentId = comment.id;

      if (!this.config.allowedUsers.includes(comment.author)) {
        continue;
      }

      const command = parseCommand(comment.body, this.config.commandPolicy);
      if (!command) {
        continue;
      }

      if (command.name === "revise" && command.argument) {
        const planBody = await this.codex.generatePlan(
          {
            ...run.normalizedIssue,
            description: `${run.normalizedIssue.description ?? ""}\n\nRevision request: ${command.argument}`.trim()
          },
          this.mustFindRepo(run.issue).localPath,
          this.runnerOptions(run.issueKey)
        );
        const planCommentId = run.planCommentId ?? findLatestPlanCommentId(comments);
        run.phase = "planned";
        run.planBody = planBody;
        run.planCommentId = planCommentId;
        state.pendingCodingQueue = state.pendingCodingQueue.filter((issueKey) => issueKey !== run.issueKey);
        this.removeRetryEntry(state, run.issueKey);
        run.updatedAt = nowIso();
        if (planCommentId) {
          await this.github.updateIssueComment(run.issue, planCommentId, renderPlanComment(planBody, this.config.commandPolicy));
        } else {
          run.planCommentId = await this.github.postIssueComment(
            run.issue,
            renderPlanComment(planBody, this.config.commandPolicy)
          );
        }
        if (this.statusInProgress(item.status) && !state.pendingCodingQueue.includes(run.issueKey)) {
          state.pendingCodingQueue.push(run.issueKey);
          this.emit("run.queued", "Queued run after revise command", { issueKey: run.issueKey, command: "revise" });
          codingQueued += 1;
        }
        continue;
      }

      if (command.name === "pause") {
        run.phase = "paused";
        run.updatedAt = nowIso();
        state.pendingCodingQueue = state.pendingCodingQueue.filter((issueKey) => issueKey !== run.issueKey);
        this.removeRetryEntry(state, run.issueKey);
        continue;
      }

      if (command.name === "close") {
        if (run.pullRequest) {
          await this.github.closePullRequest(run.pullRequest, run.issue);
        }

        await this.github.updateProjectStatus(item, this.config.statusPolicy.ready);
        run.pullRequest = undefined;
        run.phase = "idle";
        run.needsReplanOnReady = true;
        run.latestSummary = undefined;
        run.lastProcessedPrCommentId = 0;
        run.lastProcessedReviewCommentId = 0;
        run.updatedAt = nowIso();
        state.pendingCodingQueue = state.pendingCodingQueue.filter((issueKey) => issueKey !== run.issueKey);
        this.removeRetryEntry(state, run.issueKey);
        continue;
      }

      if (command.name === "resume" && run.phase === "paused") {
        run.phase = run.pullRequest ? "review_ready" : "planned";
        run.updatedAt = nowIso();
        continue;
      }

      if (command.name === "retry" && run.phase === "failed") {
        if (run.failureStage === "planning") {
          await this.startPlanning(state, item, this.mustFindRepo(run.issue));
        } else {
          run.phase = "planned";
          run.retryAttempt = 0;
          run.retryDueAt = undefined;
          if (!state.pendingCodingQueue.includes(run.issueKey)) {
            state.pendingCodingQueue.push(run.issueKey);
            this.emit("run.queued", "Queued run after retry command", { issueKey: run.issueKey, command: "retry" });
            codingQueued += 1;
          }
          run.updatedAt = nowIso();
          this.removeRetryEntry(state, run.issueKey);
        }
      }
    }

    if (run.pullRequest) {
      const prState = await this.github.getPullRequestState(run.pullRequest, run.issue);
      if (prState !== "open") {
        run.pullRequest = undefined;
        run.phase = "idle";
        run.needsReplanOnReady = prState === "closed";
        run.latestSummary = undefined;
        run.lastProcessedPrCommentId = 0;
        run.lastProcessedReviewCommentId = 0;
        run.updatedAt = nowIso();
        state.pendingCodingQueue = state.pendingCodingQueue.filter((issueKey) => issueKey !== run.issueKey);
        return { codingQueued };
      }

      const prComments = await this.github.listPullRequestComments(run.pullRequest, run.issue);
      for (const comment of prComments) {
        if (comment.id <= run.lastProcessedPrCommentId) {
          continue;
        }
        run.lastProcessedPrCommentId = comment.id;

        if (this.config.allowedUsers.includes(comment.author) && comment.body.trim() && run.phase !== "paused") {
          if (!state.pendingCodingQueue.includes(run.issueKey)) {
            state.pendingCodingQueue.push(run.issueKey);
            this.emit("run.queued", "Queued run from new PR comment", { issueKey: run.issueKey });
            codingQueued += 1;
          }
        }
      }

      const reviewComments = await this.github.listReviewComments(run.pullRequest, run.issue);
      for (const comment of reviewComments) {
        if (comment.id <= run.lastProcessedReviewCommentId) {
          continue;
        }
        run.lastProcessedReviewCommentId = comment.id;

        if (this.config.allowedUsers.includes(comment.author) && comment.body.trim() && run.phase !== "paused") {
          if (!state.pendingCodingQueue.includes(run.issueKey)) {
            state.pendingCodingQueue.push(run.issueKey);
            this.emit("run.queued", "Queued run from new review comment", { issueKey: run.issueKey });
            codingQueued += 1;
          }
        }
      }
    }

    return { codingQueued };
  }

  private async startCoding(state: RuntimeState, issueKeyValue: string) {
    const run = state.runs[issueKeyValue];
    if (!run || !run.planBody) {
      throw new Error(`No approved run found for ${issueKeyValue}.`);
    }

    const project = this.mustFindRepo(run.issue);
    if (!state.activeCodingIssueKeys?.includes(issueKeyValue)) {
      state.activeCodingIssueKeys = [...(state.activeCodingIssueKeys ?? []), issueKeyValue];
    }
    state.pendingCodingQueue = state.pendingCodingQueue.filter((key) => key !== issueKeyValue);
    run.phase = "coding";
    run.updatedAt = nowIso();
    if (run.stopRequested) {
      throw new StopRequestedError(run.stopReason ?? "Run stop requested before coding started.");
    }
    this.emit("run.coding.started", "Started coding run", { issueKey: issueKeyValue, phase: run.phase });

    try {
      const issueComments = await this.github.listIssueComments(run.issue);
      const prComments = run.pullRequest
        ? await this.github.listPullRequestComments(run.pullRequest, run.issue)
        : [];
      const reviewComments = run.pullRequest
        ? await this.github.listReviewComments(run.pullRequest, run.issue)
        : [];
      const feedback = [
        ...issueComments
          .filter(
            (comment) =>
              comment.id > run.lastProcessedIssueCommentId &&
              this.config.allowedUsers.includes(comment.author) &&
              Boolean(parseCommand(comment.body, this.config.commandPolicy) === null && comment.body.trim())
          )
          .map((comment) => comment.body.trim()),
        ...prComments
          .filter(
            (comment) =>
              comment.id > run.lastProcessedPrCommentId &&
              this.config.allowedUsers.includes(comment.author) &&
              comment.body.trim()
          )
          .map((comment) => comment.body.trim()),
        ...reviewComments
          .filter(
            (comment) =>
              comment.id > run.lastProcessedReviewCommentId &&
              this.config.allowedUsers.includes(comment.author) &&
              comment.body.trim()
          )
          .map((comment) => comment.body.trim())
      ];
      if (run.stopRequested) {
        throw new StopRequestedError(run.stopReason ?? "Run stop requested while preparing coding.");
      }

      const worktree = await this.git.prepareWorktree(project, run.issue);
      run.branchName = worktree.branchName;
      run.worktreePath = worktree.worktreePath;
      run.baseBranch = worktree.baseBranch;
      run.normalizedIssue.branch_name = worktree.branchName;
      run.needsReplanOnReady = false;
      if (run.stopRequested) {
        throw new StopRequestedError(run.stopReason ?? "Run stop requested before implementation.");
      }

      const abortController = new AbortController();
      const stopMonitor = this.startEligibilityAbortMonitor(run, abortController);
      let summary: string;
      try {
        summary = await this.codex.implement(
          run.normalizedIssue,
          worktree.worktreePath,
          run.planBody,
          feedback,
          this.runnerOptions(run.issueKey, abortController.signal)
        );
      } finally {
        stopMonitor();
      }
      await this.git.commitAndPush(project, run.issue, worktree);
      const pr = await this.github.createOrFindDraftPr(
        run.issue,
        worktree.branchName,
        worktree.baseBranch,
        renderPrComment(run.issue, `${summary}${summarizeFeedback(feedback)}`, this.config.commandPolicy)
      );

      await this.github.postIssueComment(run.issue, renderIssueCompletionComment(summary, pr.url));
      const postedPrCommentId = await this.github.postPullRequestComment(
        pr,
        run.issue,
        renderPrComment(run.issue, `${summary}${summarizeFeedback(feedback)}`, this.config.commandPolicy)
      );

      run.phase = "review_ready";
      run.pullRequest = pr;
      run.latestSummary = summary;
      run.lastProcessedIssueCommentId = maxCommentId(issueComments);
      run.lastProcessedPrCommentId = Math.max(
        postedPrCommentId,
        prComments.reduce((max, comment) => Math.max(max, comment.id), 0)
      );
      run.lastProcessedReviewCommentId = reviewComments.reduce((max, comment) => Math.max(max, comment.id), 0);
      run.updatedAt = nowIso();
      run.retryAttempt = 0;
      run.retryDueAt = undefined;
      this.removeRetryEntry(state, issueKeyValue);
      state.activeCodingIssueKeys = (state.activeCodingIssueKeys ?? []).filter((key) => key !== issueKeyValue);
      this.emit("run.review_ready", "Run moved to review_ready after successful coding", {
        issueKey: issueKeyValue,
        phase: run.phase,
        pullRequestNumber: pr.number
      });
    } catch (error) {
      const abortError = error instanceof Error && (error.name === "AbortError" || (error as any).code === "ABORT_ERR");
      if (error instanceof StopRequestedError || (abortError && run.stopRequested)) {
        run.phase = "idle";
        run.updatedAt = nowIso();
        this.removeRetryEntry(state, issueKeyValue);
        state.activeCodingIssueKeys = (state.activeCodingIssueKeys ?? []).filter((key) => key !== issueKeyValue);
        this.emit("run.stopped", "Run stopped before completion due to stop request", {
          issueKey: issueKeyValue,
          reason: run.stopReason ?? error.message
        });
        return;
      }
      run.phase = "failed";
      run.failureStage = "coding";
      this.scheduleRetry(state, run);
      run.updatedAt = nowIso();
      state.activeCodingIssueKeys = (state.activeCodingIssueKeys ?? []).filter((key) => key !== issueKeyValue);
      this.emit("run.coding.failed", "Coding run failed and retry was scheduled", {
        issueKey: issueKeyValue,
        phase: run.phase,
        retryAttempt: run.retryAttempt,
        retryDueAt: run.retryDueAt,
        retryExhausted: !run.retryDueAt
      });
      await this.github.postIssueComment(
        run.issue,
        `Glide coding run failed.\n\n${error instanceof Error ? error.message : "unknown error"}`
      );
      throw error;
    }
  }

  private findRepo(issue: IssueRef) {
    return this.config.project.repos.find(
      (candidate) => candidate.owner === issue.owner && candidate.repo === issue.repo
    );
  }

  private mustFindRepo(issue: IssueRef) {
    const repo = this.findRepo(issue);

    if (!repo) {
      throw new Error(`No configured repo mapping for ${issue.owner}/${issue.repo}.`);
    }

    return repo;
  }

  private scheduleRetry(state: RuntimeState, run: RunRecord) {
    const nextAttempt = (run.retryAttempt ?? 0) + 1;
    run.retryAttempt = nextAttempt;
    if (nextAttempt > this.config.retryMaxAttempts) {
      run.retryDueAt = undefined;
      this.removeRetryEntry(state, run.issueKey);
      this.emit("run.retry.exhausted", "Retry budget exhausted for run", {
        issueKey: run.issueKey,
        attempt: nextAttempt,
        maxAttempts: this.config.retryMaxAttempts
      });
      return;
    }

    const seconds = Math.min(
      this.config.retryMaxDelaySeconds,
      this.config.retryBaseDelaySeconds * 2 ** Math.max(0, nextAttempt - 1)
    );
    const dueAt = new Date(Date.now() + seconds * 1000).toISOString();
    run.retryDueAt = dueAt;
    this.removeRetryEntry(state, run.issueKey);
    state.retryQueue = [...(state.retryQueue ?? []), { issueKey: run.issueKey, dueAt, attempt: nextAttempt }].sort(
      (a, b) => toEpochMs(a.dueAt) - toEpochMs(b.dueAt)
    );
    this.emit("run.retry.scheduled", "Scheduled retry for failed run", {
      issueKey: run.issueKey,
      attempt: nextAttempt,
      dueAt
    });
  }

  private activateDueRetries(state: RuntimeState) {
    const now = Date.now();
    const remaining = [];
    for (const entry of state.retryQueue ?? []) {
      const run = state.runs[entry.issueKey];
      if (!run) {
        continue;
      }
      if (toEpochMs(entry.dueAt) <= now) {
        run.phase = "planned";
        run.updatedAt = nowIso();
        if (!state.pendingCodingQueue.includes(entry.issueKey)) {
          state.pendingCodingQueue.push(entry.issueKey);
        }
        this.emit("run.retry.activated", "Activated due retry and re-queued run", {
          issueKey: entry.issueKey,
          attempt: entry.attempt
        });
        continue;
      }
      remaining.push(entry);
    }
    state.retryQueue = remaining;
  }

  private removeRetryEntry(state: RuntimeState, issueKeyValue: string) {
    state.retryQueue = (state.retryQueue ?? []).filter((entry) => entry.issueKey !== issueKeyValue);
  }

  private reconcileTerminalRuns(state: RuntimeState, items: ProjectItemSnapshot[]) {
    const byIssue = new Map<string, ProjectItemSnapshot>();
    for (const item of items) {
      const normalizedIssue = projectItemNormalizedIssue(item);
      if (!normalizedIssue) continue;
      byIssue.set(normalizedIssue.identifier, item);
    }

    for (const [key, run] of Object.entries(state.runs)) {
      const item = byIssue.get(key);
      if (!item) {
        state.pendingCodingQueue = state.pendingCodingQueue.filter((entry) => entry !== key);
        this.removeRetryEntry(state, key);
        this.emit("run.reconciled.removed", "Removed run from active queues because item is missing", { issueKey: key });
        continue;
      }
      if (this.statusDone(item.status) || this.statusBlocked(item.status)) {
        state.pendingCodingQueue = state.pendingCodingQueue.filter((entry) => entry !== key);
        this.removeRetryEntry(state, key);
        run.stopRequested = true;
        run.stopReason = `Issue reached terminal status: ${item.status}`;
        run.phase = "idle";
        run.updatedAt = nowIso();
        this.emit("run.reconciled.terminal", "Idled run due to terminal tracker state", {
          issueKey: key,
          status: item.status
        });
      }
    }
  }

  private requestStopForIneligibleRuns(state: RuntimeState, statusByIssue: Map<string, string>) {
    for (const issueKeyValue of state.activeCodingIssueKeys ?? []) {
      const run = state.runs[issueKeyValue];
      const status = statusByIssue.get(issueKeyValue);
      if (!run) {
        continue;
      }
      if (!status || !this.isCodingEligibleStatus(status)) {
        run.stopRequested = true;
        run.stopReason = status
          ? `Active run became ineligible (status: ${status})`
          : "Active run issue missing from tracker snapshot";
        run.updatedAt = nowIso();
        this.emit("run.stop.requested", "Requested stop for active run that is no longer eligible", {
          issueKey: issueKeyValue,
          status: status ?? null
        });
      }
    }
  }
}
