import test from "node:test";
import assert from "node:assert/strict";

import { GlideEngine } from "./engine.js";
import type {
  CodexPort,
  DoctorCheck,
  GitHubPort,
  GitPort,
  GlideConfig,
  IssueComment,
  IssueRef,
  NormalizedIssue,
  ProjectSnapshot,
  PullRequestRef,
  ReviewComment,
  RuntimeState,
  WorktreeInfo
} from "./types.js";

const issueFoo: IssueRef = {
  owner: "empotts",
  repo: "foo",
  number: 12,
  title: "Add planning gate",
  body: "Need a plan before coding.",
  url: "https://github.com/empotts/foo/issues/12"
};

const issueBar: IssueRef = {
  owner: "empotts",
  repo: "bar",
  number: 24,
  title: "Polish review loop",
  body: "Need follow-up review automation.",
  url: "https://github.com/empotts/bar/issues/24"
};

function normalizedIssue(issue: IssueRef, status: string): NormalizedIssue {
  return {
    id: `${issue.owner}/${issue.repo}#${issue.number}`,
    identifier: `${issue.owner}/${issue.repo}#${issue.number}`,
    title: issue.title,
    description: issue.body,
    priority: null,
    state: status,
    branch_name: null,
    url: issue.url,
    labels: []
  };
}

function normalizeSnapshot(snapshot: ProjectSnapshot): ProjectSnapshot {
  return {
    ...snapshot,
    items: snapshot.items.map((item) =>
      item.issue
        ? { ...item, normalizedIssue: item.normalizedIssue ?? normalizedIssue(item.issue, item.status) }
        : { ...item, normalizedIssue: null }
    )
  };
}

class FakeGitHub implements GitHubPort {
  snapshot: ProjectSnapshot;
  doctorChecks: DoctorCheck[] = [];
  issueComments: Record<string, IssueComment[]> = {};
  prComments: Record<string, IssueComment[]> = {};
  reviewComments: Record<string, ReviewComment[]> = {};
  prStates: Record<string, "open" | "closed" | "merged"> = {};
  issuePosts: string[] = [];
  issueUpdates: Array<{ commentId: number; body: string }> = [];
  prPosts: string[] = [];
  closedPrs: number[] = [];
  movedStatuses: string[] = [];

  constructor(snapshot?: ProjectSnapshot) {
    this.snapshot = normalizeSnapshot(snapshot ?? {
      projectId: "project-1",
      projectOwner: "empotts",
      projectNumber: 3,
      statusFieldId: "status-field",
      statusOptionIds: {
        Todo: "a",
        Ready: "ready",
        "In Progress": "b",
        "In Review": "c",
        Blocked: "d",
        Done: "e"
      },
      items: [
        {
          projectItemId: "item-1",
          projectId: "project-1",
          statusFieldId: "status-field",
          statusOptionIds: {
            Todo: "a",
            Ready: "ready",
            "In Progress": "b",
            "In Review": "c",
            Blocked: "d",
            Done: "e"
          },
          status: "Ready",
          issue: issueFoo
        }
      ]
    });
  }

  async doctor(): Promise<DoctorCheck[]> {
    return this.doctorChecks;
  }

  async fetchProjectSnapshot(): Promise<ProjectSnapshot> {
    return this.snapshot;
  }

  async listIssueComments(issue: IssueRef): Promise<IssueComment[]> {
    return this.issueComments[`${issue.owner}/${issue.repo}#${issue.number}`] ?? [];
  }

  async listPullRequestComments(pr: PullRequestRef): Promise<IssueComment[]> {
    return this.prComments[String(pr.number)] ?? [];
  }

  async listReviewComments(pr: PullRequestRef): Promise<ReviewComment[]> {
    return this.reviewComments[String(pr.number)] ?? [];
  }

  async getPullRequestState(pr: PullRequestRef): Promise<"open" | "closed" | "merged"> {
    return this.prStates[String(pr.number)] ?? "open";
  }

  async postIssueComment(_issue: IssueRef, body: string): Promise<number> {
    this.issuePosts.push(body);
    return this.issuePosts.length;
  }

  async updateIssueComment(_issue: IssueRef, commentId: number, body: string): Promise<void> {
    this.issueUpdates.push({ commentId, body });
  }

  async closePullRequest(pr: PullRequestRef): Promise<void> {
    this.closedPrs.push(pr.number);
    this.prStates[String(pr.number)] = "closed";
  }

  async createOrFindDraftPr(): Promise<PullRequestRef> {
    return { number: 44, url: "https://example.com/pr/44", title: "Draft", isDraft: true };
  }

  async postPullRequestComment(_pr: PullRequestRef, _issue: IssueRef, body: string): Promise<number> {
    this.prPosts.push(body);
    return 100 + this.prPosts.length;
  }

  async updateProjectStatus(_item: any, status: string): Promise<void> {
    this.movedStatuses.push(status);
  }
}

class FakeCodex implements CodexPort {
  implementCount = 0;
  failImplement = false;
  async doctor(): Promise<DoctorCheck[]> {
    return [];
  }
  async generatePlan(): Promise<string> {
    return "## Summary\nPlan\n\n## Implementation Steps\n- step";
  }
  async implement(): Promise<string> {
    this.implementCount += 1;
    if (this.failImplement) {
      throw new Error("synthetic codex failure");
    }
    return "## Summary\nImplemented\n\n## Checks\n- test";
  }
}

class FakeGit implements GitPort {
  doctorChecks: DoctorCheck[] = [];
  async doctor(): Promise<DoctorCheck[]> {
    return this.doctorChecks;
  }
  async matchesRepoCheckout(): Promise<boolean> {
    return true;
  }
  async findRepoCandidates(): Promise<string[]> {
    return [];
  }
  async cloneRepo(_baseDirectory: string, repo: { repo: string }): Promise<string> {
    return `/tmp/${repo.repo}`;
  }
  async cleanupManagedWorktrees(): Promise<string[]> {
    return [];
  }
  async prepareWorktree(_repo: any, issue: IssueRef): Promise<WorktreeInfo> {
    return {
      branchName: `codex/${issue.number}-work`,
      worktreePath: `/tmp/${issue.repo}`,
      baseBranch: "main"
    };
  }
  async commitAndPush(): Promise<boolean> {
    return true;
  }
}

function makeConfig(): GlideConfig {
  return {
    configPath: "/tmp/.glide/config.json",
    workflowPath: "/tmp/WORKFLOW.md",
    project: {
      projectOwner: "empotts",
      projectNumber: 3,
      repos: [
        { owner: "empotts", repo: "foo", localPath: "/tmp/foo" },
        { owner: "empotts", repo: "bar", localPath: "/tmp/bar" }
      ]
    },
    pollIntervalSeconds: 60,
    maxConcurrency: 1,
    statePath: "/tmp/glide.json",
    reposRoot: "/tmp/repos",
    worktreesRoot: "/tmp/worktrees",
    retryBaseDelaySeconds: 30,
    retryMaxDelaySeconds: 900,
    retryMaxAttempts: 5,
    statusPolicy: {
      ready: "Ready",
      inProgress: "In Progress",
      inReview: "In Review",
      done: "Done",
      blocked: "Blocked"
    },
    commandPolicy: {
      close: "/glide close",
      revise: "/glide revise",
      pause: "/glide pause",
      resume: "/glide resume",
      retry: "/glide retry"
    },
    allowedUsers: ["empotts"],
    codexModel: "gpt-5.3-codex",
    codexReasoningEffort: "medium",
    codexSearch: false
  };
}

function emptyState(): RuntimeState {
  return { version: 1, projectItems: {}, runs: {}, pendingCodingQueue: [] };
}

function inProgressSnapshotWithTwoIssues(): ProjectSnapshot {
  return {
    projectId: "project-1",
    projectOwner: "empotts",
    projectNumber: 3,
    statusFieldId: "status-field",
    statusOptionIds: {
      Todo: "a",
      Ready: "ready",
      "In Progress": "b",
      "In Review": "c",
      Blocked: "d",
      Done: "e"
    },
    items: [
      {
        projectItemId: "item-1",
        projectId: "project-1",
        statusFieldId: "status-field",
        statusOptionIds: {
          Todo: "a",
          Ready: "ready",
          "In Progress": "b",
          "In Review": "c",
          Blocked: "d",
          Done: "e"
        },
        status: "In Progress",
        issue: issueFoo
      },
      {
        projectItemId: "item-2",
        projectId: "project-1",
        statusFieldId: "status-field",
        statusOptionIds: {
          Todo: "a",
          Ready: "ready",
          "In Progress": "b",
          "In Review": "c",
          Blocked: "d",
          Done: "e"
        },
        status: "In Progress",
        issue: issueBar
      }
    ]
  };
}

test("sync detects Ready and posts one plan for a mapped repo", async () => {
  const github = new FakeGitHub();
  const engine = new GlideEngine(makeConfig(), github, new FakeCodex(), new FakeGit());

  const result = await engine.syncOnce(emptyState());

  assert.equal(result.summary.runsCreated, 1);
  assert.equal(Object.keys(result.state.runs).length, 1);
  assert.equal(result.state.runs["empotts/foo#12"].phase, "planned");
  assert.equal(result.state.runs["empotts/foo#12"].planCommentId, 1);
  assert.equal(result.state.runs["empotts/foo#12"].normalizedIssue?.identifier, "empotts/foo#12");
  assert.equal(github.issuePosts.length, 1);
});

test("shared project can plan items from multiple mapped repos", async () => {
  const github = new FakeGitHub({
    projectId: "project-1",
    projectOwner: "empotts",
    projectNumber: 3,
    statusFieldId: "status-field",
    statusOptionIds: {
      Todo: "a",
      Ready: "ready",
      "In Progress": "b",
      "In Review": "c",
      Blocked: "d",
      Done: "e"
    },
    items: [
      {
        projectItemId: "item-1",
        projectId: "project-1",
        statusFieldId: "status-field",
        statusOptionIds: {
          Todo: "a",
          Ready: "ready",
          "In Progress": "b",
          "In Review": "c",
          Blocked: "d",
          Done: "e"
        },
        status: "Ready",
        issue: issueFoo
      },
      {
        projectItemId: "item-2",
        projectId: "project-1",
        statusFieldId: "status-field",
        statusOptionIds: {
          Todo: "a",
          Ready: "ready",
          "In Progress": "b",
          "In Review": "c",
          Blocked: "d",
          Done: "e"
        },
        status: "Ready",
        issue: issueBar
      }
    ]
  });
  const engine = new GlideEngine(makeConfig(), github, new FakeCodex(), new FakeGit());

  const result = await engine.syncOnce(emptyState());

  assert.equal(result.summary.runsCreated, 2);
  assert.equal(Object.keys(result.state.runs).length, 2);
  assert.equal(result.state.runs["empotts/foo#12"].phase, "planned");
  assert.equal(result.state.runs["empotts/bar#24"].phase, "planned");
});

test("moving to In Progress queues and completes coding without approval", async () => {
  const github = new FakeGitHub();
  const engine = new GlideEngine(makeConfig(), github, new FakeCodex(), new FakeGit());

  const initial = await engine.syncOnce(emptyState());
  github.snapshot.items[0].status = "In progress";
  const afterMove = await engine.syncOnce(initial.state);

  assert.equal(afterMove.summary.codingQueued, 1);
  assert.equal(afterMove.summary.codingRunsCompleted, 1);
  assert.equal(afterMove.state.runs["empotts/foo#12"].phase, "review_ready");
  assert.deepEqual(github.movedStatuses, []);
  assert.equal(github.prPosts.length, 1);
});

test("revise posts a new plan and does not start coding", async () => {
  const github = new FakeGitHub();
  const engine = new GlideEngine(makeConfig(), github, new FakeCodex(), new FakeGit());

  const initial = await engine.syncOnce(emptyState());
  github.issueComments["empotts/foo#12"] = [
    {
      id: 31,
      author: "empotts",
      body: "/glide revise focus on the API boundary first",
      createdAt: "2026-03-28T12:10:00.000Z"
    }
  ];

  const revised = await engine.syncOnce(initial.state);

  assert.equal(revised.state.runs["empotts/foo#12"].phase, "planned");
  assert.equal(revised.summary.codingRunsCompleted, 0);
  assert.equal(github.issuePosts.length, 1);
  assert.equal(github.issueUpdates.length, 1);
  assert.equal(github.issueUpdates[0]?.commentId, 1);
});

test("revise falls back to updating the latest existing Glide plan comment", async () => {
  const github = new FakeGitHub();
  const engine = new GlideEngine(makeConfig(), github, new FakeCodex(), new FakeGit());

  const initial = await engine.syncOnce(emptyState());
  delete initial.state.runs["empotts/foo#12"].planCommentId;
  github.issueComments["empotts/foo#12"] = [
    {
      id: 1,
      author: "empotts",
      body: "## Glide Plan\n\nOld plan",
      createdAt: "2026-03-29T12:00:00.000Z"
    },
    {
      id: 31,
      author: "empotts",
      body: "/glide revise focus on the API boundary first",
      createdAt: "2026-03-29T12:10:00.000Z"
    }
  ];

  const revised = await engine.syncOnce(initial.state);

  assert.equal(revised.state.runs["empotts/foo#12"].planCommentId, 1);
  assert.equal(github.issueUpdates.length, 1);
  assert.equal(github.issueUpdates[0]?.commentId, 1);
});

test("new open PR comments queue a follow-up coding run", async () => {
  const github = new FakeGitHub();
  const engine = new GlideEngine(makeConfig(), github, new FakeCodex(), new FakeGit());

  const planned = await engine.syncOnce(emptyState());
  github.snapshot.items[0].status = "In Progress";
  const coded = await engine.syncOnce(planned.state);

  github.prComments["44"] = [
    {
      id: 191,
      author: "empotts",
      body: "Please address the review notes around validation.",
      createdAt: "2026-03-28T12:30:00.000Z"
    }
  ];

  const rerun = await engine.syncOnce(coded.state);

  assert.equal(rerun.summary.codingQueued, 1);
  assert.equal(rerun.summary.codingRunsCompleted, 1);
  assert.equal(rerun.state.runs["empotts/foo#12"].phase, "review_ready");
});

test("glide ignores its own newly-posted PR summary comment on the next sync", async () => {
  const github = new FakeGitHub();
  const engine = new GlideEngine(makeConfig(), github, new FakeCodex(), new FakeGit());

  const planned = await engine.syncOnce(emptyState());
  github.snapshot.items[0].status = "In Progress";
  const coded = await engine.syncOnce(planned.state);

  github.prComments["44"] = [
    {
      id: 101,
      author: "empotts",
      body: github.prPosts[0] ?? "Linked issue:\n\n## Glide Summary",
      createdAt: "2026-03-29T20:15:00.000Z"
    }
  ];

  const next = await engine.syncOnce(coded.state);

  assert.equal(next.summary.codingQueued, 0);
  assert.equal(next.summary.codingRunsCompleted, 0);
  assert.equal(next.state.runs["empotts/foo#12"].lastProcessedPrCommentId, 101);
});

test("closed PR detaches from the run and waits for Ready before replanning", async () => {
  const github = new FakeGitHub();
  const engine = new GlideEngine(makeConfig(), github, new FakeCodex(), new FakeGit());

  const planned = await engine.syncOnce(emptyState());
  github.snapshot.items[0].status = "In Progress";
  const coded = await engine.syncOnce(planned.state);

  github.prStates["44"] = "closed";
  github.snapshot.items[0].status = "In review";
  const detached = await engine.syncOnce(coded.state);

  assert.equal(detached.state.runs["empotts/foo#12"].pullRequest, undefined);
  assert.equal(detached.state.runs["empotts/foo#12"].phase, "idle");
  assert.equal(detached.state.runs["empotts/foo#12"].needsReplanOnReady, true);

  github.snapshot.items[0].status = "In progress";
  const stillWaiting = await engine.syncOnce(detached.state);

  assert.equal(stillWaiting.summary.runsCreated, 0);
  assert.equal(stillWaiting.summary.codingQueued, 0);
  assert.equal(stillWaiting.state.runs["empotts/foo#12"].phase, "idle");

  github.snapshot.items[0].status = "Ready";
  const replanned = await engine.syncOnce(stillWaiting.state);

  assert.equal(replanned.summary.runsCreated, 1);
  assert.equal(replanned.state.runs["empotts/foo#12"].phase, "planned");
  assert.equal(replanned.state.runs["empotts/foo#12"].pullRequest, undefined);
  assert.equal(replanned.state.runs["empotts/foo#12"].needsReplanOnReady, false);
});

test("glide close closes the PR and sends the ticket back to Ready", async () => {
  const github = new FakeGitHub();
  const engine = new GlideEngine(makeConfig(), github, new FakeCodex(), new FakeGit());

  const planned = await engine.syncOnce(emptyState());
  github.snapshot.items[0].status = "In Progress";
  const coded = await engine.syncOnce(planned.state);

  github.issueComments["empotts/foo#12"] = [
    {
      id: 101,
      author: "empotts",
      body: "/glide close",
      createdAt: "2026-03-29T13:00:00.000Z"
    }
  ];
  github.snapshot.items[0].status = "In review";

  const closed = await engine.syncOnce(coded.state);

  assert.deepEqual(github.closedPrs, [44]);
  assert.deepEqual(github.movedStatuses, ["Ready"]);
  assert.equal(closed.state.runs["empotts/foo#12"].pullRequest, undefined);
  assert.equal(closed.state.runs["empotts/foo#12"].phase, "idle");
  assert.equal(closed.state.runs["empotts/foo#12"].needsReplanOnReady, true);
});

test("unmapped repo is reported and skipped without blocking mapped items", async () => {
  const github = new FakeGitHub({
    projectId: "project-1",
    projectOwner: "empotts",
    projectNumber: 3,
    statusFieldId: "status-field",
    statusOptionIds: {
      Todo: "a",
      Ready: "ready",
      "In Progress": "b",
      "In Review": "c",
      Blocked: "d",
      Done: "e"
    },
    items: [
      {
        projectItemId: "item-1",
        projectId: "project-1",
        statusFieldId: "status-field",
        statusOptionIds: {
          Todo: "a",
          Ready: "ready",
          "In Progress": "b",
          "In Review": "c",
          Blocked: "d",
          Done: "e"
        },
        status: "Ready",
        issue: issueFoo
      },
      {
        projectItemId: "item-9",
        projectId: "project-1",
        statusFieldId: "status-field",
        statusOptionIds: {
          Todo: "a",
          Ready: "ready",
          "In Progress": "b",
          "In Review": "c",
          Blocked: "d",
          Done: "e"
        },
        status: "Ready",
        issue: {
          owner: "empotts",
          repo: "missing",
          number: 99,
          title: "Unmapped work",
          body: "",
          url: "https://github.com/empotts/missing/issues/99"
        }
      }
    ]
  });
  const engine = new GlideEngine(makeConfig(), github, new FakeCodex(), new FakeGit());

  const result = await engine.syncOnce(emptyState());

  assert.equal(result.summary.runsCreated, 1);
  assert.equal(result.state.runs["empotts/foo#12"].phase, "planned");
  assert.ok(result.summary.failures.some((failure) => failure.includes("Repo not configured locally")));
});

test("setup reports missing project scope and invalid local repo path", async () => {
  const github = new FakeGitHub();
  github.doctorChecks = [
    {
      name: "GitHub project scope",
      ok: false,
      detail: "Missing project scope. Run `gh auth refresh -s project`."
    }
  ];
  const git = new FakeGit();
  git.doctorChecks = [
    {
      name: "Repo checkout empotts/foo",
      ok: false,
      detail: "Not a valid git checkout."
    }
  ];

  const engine = new GlideEngine(makeConfig(), github, new FakeCodex(), git);
  const result = await engine.setup();

  assert.equal(result.ok, false);
  assert.ok(result.lines.some((line) => line.includes("Missing project scope")));
  assert.ok(result.lines.some((line) => line.includes("Not a valid git checkout")));
});

test("maxConcurrency allows coding multiple queued runs in one sync", async () => {
  const github = new FakeGitHub(inProgressSnapshotWithTwoIssues());
  const codex = new FakeCodex();
  const config = { ...makeConfig(), maxConcurrency: 2 };
  const engine = new GlideEngine(config, github, codex, new FakeGit());

  const result = await engine.syncOnce(emptyState());

  assert.equal(result.summary.runsCreated, 2);
  assert.equal(result.summary.codingRunsCompleted, 2);
  assert.equal(codex.implementCount, 2);
  assert.equal(result.state.pendingCodingQueue.length, 0);
  assert.equal(result.state.activeCodingIssueKeys?.length ?? 0, 0);
});

test("failed coding schedules retry and a later sync activates it", async () => {
  const github = new FakeGitHub();
  const codex = new FakeCodex();
  codex.failImplement = true;
  const config = { ...makeConfig(), retryBaseDelaySeconds: 1, retryMaxDelaySeconds: 2 };
  const engine = new GlideEngine(config, github, codex, new FakeGit());

  const planned = await engine.syncOnce(emptyState());
  github.snapshot.items[0].status = "In Progress";
  const failed = await engine.syncOnce(planned.state);
  const run = failed.state.runs["empotts/foo#12"];

  assert.equal(run.phase, "failed");
  assert.equal(run.retryAttempt, 1);
  assert.ok(run.retryDueAt);
  assert.equal((failed.state.retryQueue ?? []).length, 1);

  codex.failImplement = false;
  if (failed.state.retryQueue?.[0]) {
    failed.state.retryQueue[0].dueAt = "2000-01-01T00:00:00.000Z";
  }
  const retried = await engine.syncOnce(failed.state);

  assert.equal(retried.summary.codingRunsCompleted, 1);
  assert.equal(retried.state.runs["empotts/foo#12"].phase, "review_ready");
  assert.equal((retried.state.retryQueue ?? []).length, 0);
});

test("retry exhaustion stops scheduling after max attempts", async () => {
  const github = new FakeGitHub();
  const codex = new FakeCodex();
  codex.failImplement = true;
  const config = { ...makeConfig(), retryBaseDelaySeconds: 1, retryMaxDelaySeconds: 2, retryMaxAttempts: 1 };
  const engine = new GlideEngine(config, github, codex, new FakeGit());

  const planned = await engine.syncOnce(emptyState());
  github.snapshot.items[0].status = "In Progress";
  const firstFailure = await engine.syncOnce(planned.state);
  assert.equal((firstFailure.state.retryQueue ?? []).length, 1);
  assert.equal(firstFailure.state.runs["empotts/foo#12"].retryAttempt, 1);

  if (firstFailure.state.retryQueue?.[0]) {
    firstFailure.state.retryQueue[0].dueAt = "2000-01-01T00:00:00.000Z";
  }
  const secondFailure = await engine.syncOnce(firstFailure.state);
  assert.equal(secondFailure.state.runs["empotts/foo#12"].phase, "failed");
  assert.equal(secondFailure.state.runs["empotts/foo#12"].retryAttempt, 2);
  assert.equal(secondFailure.state.runs["empotts/foo#12"].retryDueAt, undefined);
  assert.equal((secondFailure.state.retryQueue ?? []).length, 0);
});

test("workflow-driven status policy controls planning and terminal reconciliation", async () => {
  const github = new FakeGitHub({
    projectId: "project-1",
    projectOwner: "empotts",
    projectNumber: 3,
    statusFieldId: "status-field",
    statusOptionIds: {
      Backlog: "a",
      "Ready For Work": "ready",
      Working: "b",
      QA: "c",
      Closed: "d",
      "On Hold": "e"
    },
    items: [
      {
        projectItemId: "item-1",
        projectId: "project-1",
        statusFieldId: "status-field",
        statusOptionIds: {
          Backlog: "a",
          "Ready For Work": "ready",
          Working: "b",
          QA: "c",
          Closed: "d",
          "On Hold": "e"
        },
        status: "Ready For Work",
        issue: issueFoo
      }
    ]
  });
  const config = {
    ...makeConfig(),
    statusPolicy: {
      ready: "Ready For Work",
      inProgress: "Working",
      inReview: "QA",
      done: "Closed",
      blocked: "On Hold"
    }
  };
  const engine = new GlideEngine(config, github, new FakeCodex(), new FakeGit());

  const planned = await engine.syncOnce(emptyState());
  assert.equal(planned.summary.runsCreated, 1);
  assert.equal(planned.state.runs["empotts/foo#12"].phase, "planned");

  github.snapshot.items[0].status = "Working";
  const coded = await engine.syncOnce(planned.state);
  assert.equal(coded.summary.codingRunsCompleted, 1);
  assert.equal(coded.state.runs["empotts/foo#12"].phase, "review_ready");

  github.snapshot.items[0].status = "Closed";
  const reconciled = await engine.syncOnce(coded.state);
  assert.equal(reconciled.state.runs["empotts/foo#12"].phase, "idle");
});

test("workflow-driven command policy parses custom revise command", async () => {
  const github = new FakeGitHub();
  const config = {
    ...makeConfig(),
    commandPolicy: {
      close: "/sym close",
      revise: "/sym revise",
      pause: "/sym pause",
      resume: "/sym resume",
      retry: "/sym retry"
    }
  };
  const engine = new GlideEngine(config, github, new FakeCodex(), new FakeGit());

  const initial = await engine.syncOnce(emptyState());
  github.issueComments["empotts/foo#12"] = [
    {
      id: 31,
      author: "empotts",
      body: "/sym revise focus on API compatibility",
      createdAt: "2026-03-28T12:10:00.000Z"
    }
  ];

  const revised = await engine.syncOnce(initial.state);

  assert.equal(revised.state.runs["empotts/foo#12"].phase, "planned");
  assert.equal(github.issueUpdates.length, 1);
});

test("ineligible queued run is skipped and marked stopRequested", async () => {
  const github = new FakeGitHub();
  const engine = new GlideEngine(makeConfig(), github, new FakeCodex(), new FakeGit());

  const planned = await engine.syncOnce(emptyState());
  planned.state.pendingCodingQueue.push("empotts/foo#12");
  github.snapshot.items[0].status = "Done";

  const result = await engine.syncOnce(planned.state);
  const run = result.state.runs["empotts/foo#12"];

  assert.equal(run.phase, "idle");
  assert.equal(run.stopRequested, true);
  assert.match(run.stopReason ?? "", /terminal status|ineligible/i);
  assert.equal(result.summary.codingRunsCompleted, 0);
});

test("stopRequested active run exits without retry scheduling", async () => {
  const github = new FakeGitHub();
  const codex = new FakeCodex();
  const engine = new GlideEngine(makeConfig(), github, codex, new FakeGit());

  const planned = await engine.syncOnce(emptyState());
  const run = planned.state.runs["empotts/foo#12"];
  run.stopRequested = true;
  run.stopReason = "manual stop for test";
  planned.state.pendingCodingQueue.push("empotts/foo#12");

  const result = await engine.syncOnce(planned.state);
  const updated = result.state.runs["empotts/foo#12"];

  assert.equal(codex.implementCount, 0);
  assert.equal(updated.phase, "idle");
  assert.equal(updated.retryDueAt, undefined);
  assert.equal((result.state.retryQueue ?? []).length, 0);
});
