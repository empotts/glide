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

class FakeGitHub implements GitHubPort {
  snapshot: ProjectSnapshot;
  doctorChecks: DoctorCheck[] = [];
  issueComments: Record<string, IssueComment[]> = {};
  prComments: Record<string, IssueComment[]> = {};
  reviewComments: Record<string, ReviewComment[]> = {};
  issuePosts: string[] = [];
  prPosts: string[] = [];
  movedStatuses: string[] = [];

  constructor(snapshot?: ProjectSnapshot) {
    this.snapshot = snapshot ?? {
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
    };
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

  async postIssueComment(_issue: IssueRef, body: string): Promise<number> {
    this.issuePosts.push(body);
    return this.issuePosts.length;
  }

  async createOrFindDraftPr(): Promise<PullRequestRef> {
    return { number: 44, url: "https://example.com/pr/44", title: "Draft", isDraft: true };
  }

  async postPullRequestComment(_pr: PullRequestRef, _issue: IssueRef, body: string): Promise<void> {
    this.prPosts.push(body);
  }

  async updateProjectStatus(_item: any, status: string): Promise<void> {
    this.movedStatuses.push(status);
  }
}

class FakeCodex implements CodexPort {
  async doctor(): Promise<DoctorCheck[]> {
    return [];
  }
  async generatePlan(): Promise<string> {
    return "## Summary\nPlan\n\n## Implementation Steps\n- step";
  }
  async implement(): Promise<string> {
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
    project: {
      projectOwner: "empotts",
      projectNumber: 3,
      repos: [
        { owner: "empotts", repo: "foo", localPath: "/tmp/foo" },
        { owner: "empotts", repo: "bar", localPath: "/tmp/bar" }
      ]
    },
    pollIntervalSeconds: 60,
    statePath: "/tmp/glide.json",
    worktreesRoot: "/tmp/worktrees",
    allowedUsers: ["empotts"],
    codexSearch: false
  };
}

function emptyState(): RuntimeState {
  return { version: 1, projectItems: {}, runs: {}, pendingCodingQueue: [] };
}

test("sync detects Ready and posts one plan for a mapped repo", async () => {
  const github = new FakeGitHub();
  const engine = new GlideEngine(makeConfig(), github, new FakeCodex(), new FakeGit());

  const result = await engine.syncOnce(emptyState());

  assert.equal(result.summary.runsCreated, 1);
  assert.equal(Object.keys(result.state.runs).length, 1);
  assert.equal(result.state.runs["empotts/foo#12"].phase, "planned");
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
  assert.deepEqual(github.movedStatuses, ["In Review"]);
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
  assert.equal(github.issuePosts.length, 2);
});

test("new open PR comments queue a follow-up coding run", async () => {
  const github = new FakeGitHub();
  const engine = new GlideEngine(makeConfig(), github, new FakeCodex(), new FakeGit());

  const planned = await engine.syncOnce(emptyState());
  github.snapshot.items[0].status = "In Progress";
  const coded = await engine.syncOnce(planned.state);

  github.prComments["44"] = [
    {
      id: 91,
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
