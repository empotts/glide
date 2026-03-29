import type {
  CodexPort,
  GitHubPort,
  GitPort,
  GlideConfig,
  IssueComment,
  IssueRef,
  ProjectItemSnapshot,
  RepoMapping,
  RunRecord,
  RuntimeState,
  SyncSummary
} from "./types.js";
import { issueKey, nowIso, parseCommand, repoKey, statusMatches } from "./util.js";

function maxCommentId(comments: IssueComment[]) {
  return comments.reduce((max, comment) => Math.max(max, comment.id), 0);
}

function renderPlanComment(planBody: string) {
  return [
    "## Glide Plan",
    "",
    planBody,
    "",
    "Commands:",
    "- `/glide close`",
    "- `/glide revise <instruction>`",
    "- `/glide pause`",
    "- `/glide resume`",
    "- `/glide retry`"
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

function renderPrComment(issue: IssueRef, summary: string) {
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
    "- `/glide close`",
    "- `/glide revise <instruction>`",
    "- `/glide pause`",
    "- `/glide resume`",
    "- `/glide retry`",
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

export class GlideEngine {
  constructor(
    private readonly config: GlideConfig,
    private readonly github: GitHubPort,
    private readonly codex: CodexPort,
    private readonly git: GitPort
  ) {}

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

      const requiredStatuses = ["Ready", "In progress", "In review", "Done"];
      const missingStatuses = requiredStatuses.filter(
        (status) => !statusOptions.some((option) => statusMatches(option, status))
      );

      if (missingStatuses.length) {
        ok = false;
        lines.push(`FAIL  Missing status options: ${missingStatuses.join(", ")}`);
      }

      if (!statusOptions.some((option) => statusMatches(option, "Blocked"))) {
        lines.push("INFO  Optional status missing: Blocked");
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

    for (const item of snapshot.items) {
      if (!item.issue) {
        continue;
      }

      const key = issueKey(item.issue.owner, item.issue.repo, item.issue.number);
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

      if (!state.runs[key] && statusMatches(item.status, "Ready")) {
        try {
          await this.startPlanning(state, item, repo);
          summary.runsCreated += 1;
        } catch (error) {
          summary.failures.push(
            `Failed to start planning for ${key}: ${error instanceof Error ? error.message : "unknown error"}`
          );
        }
      }

      let run = state.runs[key];

      if (!run && statusMatches(item.status, "In Progress") && !statusMatches(previous?.lastStatus ?? "", "In Progress")) {
        try {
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
        statusMatches(item.status, "Ready") &&
        !statusMatches(previous?.lastStatus ?? "", "Ready")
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
        statusMatches(item.status, "In Progress") &&
        !statusMatches(previous?.lastStatus ?? "", "In Progress") &&
        run.phase !== "paused" &&
        !run.needsReplanOnReady
      ) {
        if (!state.pendingCodingQueue.includes(run.issueKey)) {
          state.pendingCodingQueue.push(run.issueKey);
          summary.codingQueued += 1;
        }
      }
    }

    if (!state.activeCodingIssueKey && state.pendingCodingQueue.length > 0) {
      const nextIssueKey = state.pendingCodingQueue.find((key) => Boolean(state.runs[key]));

      if (nextIssueKey) {
        try {
          await this.startCoding(state, nextIssueKey);
          summary.codingRunsCompleted += 1;
        } catch (error) {
          summary.failures.push(
            `Failed to run coding for ${nextIssueKey}: ${error instanceof Error ? error.message : "unknown error"}`
          );
        }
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
      status: "In Progress",
      issue: run.issue
    };

    await this.processInputs(state, run, item);

    if (!state.activeCodingIssueKey && state.pendingCodingQueue.includes(rawIssueKey)) {
      await this.startCoding(state, rawIssueKey);
    }

    return state;
  }

  private async startPlanning(state: RuntimeState, item: ProjectItemSnapshot, repo: RepoMapping) {
    if (!item.issue) {
      return;
    }

    const comments = await this.github.listIssueComments(item.issue);
    const planBody = await this.codex.generatePlan(item.issue, repo.localPath);
    const planCommentId = await this.github.postIssueComment(item.issue, renderPlanComment(planBody));
    const key = issueKey(item.issue.owner, item.issue.repo, item.issue.number);

    state.runs[key] = {
      issueKey: key,
      issue: item.issue,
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

      const command = parseCommand(comment.body);
      if (!command) {
        continue;
      }

      if (command.name === "revise" && command.argument) {
        const planBody = await this.codex.generatePlan(
          {
            ...run.issue,
            body: `${run.issue.body}\n\nRevision request: ${command.argument}`
          },
          this.mustFindRepo(run.issue).localPath
        );
        const planCommentId = run.planCommentId ?? findLatestPlanCommentId(comments);
        run.phase = "planned";
        run.planBody = planBody;
        run.planCommentId = planCommentId;
        state.pendingCodingQueue = state.pendingCodingQueue.filter((issueKey) => issueKey !== run.issueKey);
        run.updatedAt = nowIso();
        if (planCommentId) {
          await this.github.updateIssueComment(run.issue, planCommentId, renderPlanComment(planBody));
        } else {
          run.planCommentId = await this.github.postIssueComment(run.issue, renderPlanComment(planBody));
        }
        if (statusMatches(item.status, "In Progress") && !state.pendingCodingQueue.includes(run.issueKey)) {
          state.pendingCodingQueue.push(run.issueKey);
          codingQueued += 1;
        }
        continue;
      }

      if (command.name === "pause") {
        run.phase = "paused";
        run.updatedAt = nowIso();
        state.pendingCodingQueue = state.pendingCodingQueue.filter((issueKey) => issueKey !== run.issueKey);
        continue;
      }

      if (command.name === "close") {
        if (run.pullRequest) {
          await this.github.closePullRequest(run.pullRequest, run.issue);
        }

        await this.github.updateProjectStatus(item, "Ready");
        run.pullRequest = undefined;
        run.phase = "idle";
        run.needsReplanOnReady = true;
        run.latestSummary = undefined;
        run.lastProcessedPrCommentId = 0;
        run.lastProcessedReviewCommentId = 0;
        run.updatedAt = nowIso();
        state.pendingCodingQueue = state.pendingCodingQueue.filter((issueKey) => issueKey !== run.issueKey);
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
          if (!state.pendingCodingQueue.includes(run.issueKey)) {
            state.pendingCodingQueue.push(run.issueKey);
            codingQueued += 1;
          }
          run.updatedAt = nowIso();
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
          if (!state.pendingCodingQueue.includes(run.issueKey) && !state.activeCodingIssueKey) {
            state.pendingCodingQueue.push(run.issueKey);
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
          if (!state.pendingCodingQueue.includes(run.issueKey) && !state.activeCodingIssueKey) {
            state.pendingCodingQueue.push(run.issueKey);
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
    state.activeCodingIssueKey = issueKeyValue;
    run.phase = "coding";
    run.updatedAt = nowIso();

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
              Boolean(parseCommand(comment.body) === null && comment.body.trim())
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

      const worktree = await this.git.prepareWorktree(project, run.issue);
      run.branchName = worktree.branchName;
      run.worktreePath = worktree.worktreePath;
      run.baseBranch = worktree.baseBranch;
      run.needsReplanOnReady = false;

      const summary = await this.codex.implement(run.issue, worktree.worktreePath, run.planBody, feedback);
      await this.git.commitAndPush(project, run.issue, worktree);
      const pr = await this.github.createOrFindDraftPr(
        run.issue,
        worktree.branchName,
        worktree.baseBranch,
        renderPrComment(run.issue, `${summary}${summarizeFeedback(feedback)}`)
      );

      await this.github.postIssueComment(run.issue, renderIssueCompletionComment(summary, pr.url));
      const postedPrCommentId = await this.github.postPullRequestComment(
        pr,
        run.issue,
        renderPrComment(run.issue, `${summary}${summarizeFeedback(feedback)}`)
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
      state.pendingCodingQueue = state.pendingCodingQueue.filter((key) => key !== issueKeyValue);
      state.activeCodingIssueKey = undefined;
    } catch (error) {
      run.phase = "failed";
      run.failureStage = "coding";
      run.updatedAt = nowIso();
      state.activeCodingIssueKey = undefined;
      state.pendingCodingQueue = state.pendingCodingQueue.filter((key) => key !== issueKeyValue);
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
}
