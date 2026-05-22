import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { readConfigFile, writeConfigFile } from "./config.js";
import { SetupWizard, type SetupPrompter } from "./setup.js";
import type {
  DoctorCheck,
  GitHubPort,
  GitPort,
  IssueComment,
  IssueRef,
  ProjectSnapshot,
  RepoMapping,
  PullRequestRef,
  ReviewComment,
  RepoTarget,
  RunRecord,
  WorktreeInfo
} from "./types.js";

class FakeSetupGitHub implements GitHubPort {
  constructor(
    private readonly snapshot: ProjectSnapshot,
    private readonly doctorChecks: DoctorCheck[] = [
      { name: "gh CLI", ok: true, detail: "Found gh in PATH." },
      { name: "GitHub auth", ok: true, detail: "gh is authenticated." },
      { name: "GitHub project scope", ok: true, detail: "project scope detected." }
    ]
  ) {}

  async doctor() {
    return this.doctorChecks;
  }

  async fetchProjectSnapshot() {
    return this.snapshot;
  }

  async listIssueComments(_issue: IssueRef): Promise<IssueComment[]> {
    return [];
  }

  async listPullRequestComments(_pr: PullRequestRef, _issue: IssueRef): Promise<IssueComment[]> {
    return [];
  }

  async listReviewComments(_pr: PullRequestRef, _issue: IssueRef): Promise<ReviewComment[]> {
    return [];
  }

  async getPullRequestState(): Promise<"open" | "closed" | "merged"> {
    return "open";
  }

  async postIssueComment(): Promise<number> {
    return 1;
  }

  async updateIssueComment(): Promise<void> {}

  async closePullRequest(): Promise<void> {}

  async createOrFindDraftPr(): Promise<PullRequestRef> {
    return { number: 1, url: "https://example.com/pr/1", title: "Draft", isDraft: true };
  }

  async postPullRequestComment(): Promise<number> {
    return 1;
  }

  async updateProjectStatus(_item: RunRecord, _status: string): Promise<void> {}
}

class FakeSetupGit implements GitPort {
  doctorChecks: DoctorCheck[] = [];
  matchingPaths = new Set<string>();
  cloned: string[] = [];
  cleaned: Array<{ repoPath: string; managedWorktreesRoot: string }> = [];

  async doctor() {
    return this.doctorChecks;
  }

  async matchesRepoCheckout(repoPath: string) {
    return this.matchingPaths.has(path.resolve(repoPath));
  }

  async findRepoCandidates(_baseDirectory: string, _repo: RepoTarget) {
    return [];
  }

  async cloneRepo(baseDirectory: string, repo: RepoTarget) {
    const clonedPath = path.join(baseDirectory, repo.repo);
    this.cloned.push(clonedPath);
    this.matchingPaths.add(path.resolve(clonedPath));
    return clonedPath;
  }

  async cleanupManagedWorktrees(repoPath: string, managedWorktreesRoot: string) {
    this.cleaned.push({ repoPath: path.resolve(repoPath), managedWorktreesRoot: path.resolve(managedWorktreesRoot) });
    return [path.join(managedWorktreesRoot, "empotts-velorank", "2")];
  }

  async prepareWorktree(_repo: RepoMapping, _issue: IssueRef): Promise<WorktreeInfo> {
    throw new Error("Not used in setup tests.");
  }

  async commitAndPush(_repo: RepoMapping, _issue: IssueRef, _worktree: WorktreeInfo): Promise<boolean> {
    throw new Error("Not used in setup tests.");
  }
}

class FakePrompter implements SetupPrompter {
  logs: string[] = [];

  constructor(
    private readonly answers: string[],
    private readonly confirmations: boolean[] = [],
    private readonly choices: number[] = []
  ) {}

  async ask() {
    return this.answers.shift() ?? "";
  }

  async confirm() {
    return this.confirmations.shift() ?? true;
  }

  async choose() {
    return this.choices.shift() ?? 0;
  }

  log(line: string) {
    this.logs.push(line);
  }

  close() {}
}

function makeSnapshot(): ProjectSnapshot {
  return {
    projectId: "project-1",
    projectOwner: "empotts",
    projectNumber: 1,
    statusFieldId: "status",
    statusOptionIds: {
      Ready: "ready",
      "In progress": "progress",
      "In review": "review",
      Blocked: "blocked",
      Done: "done"
    },
    items: [
      {
        projectItemId: "item-1",
        projectId: "project-1",
        statusFieldId: "status",
        statusOptionIds: {
          Ready: "ready",
          "In progress": "progress",
          "In review": "review",
          Blocked: "blocked",
          Done: "done"
        },
        status: "Ready",
        issue: {
          owner: "empotts",
          repo: "velorank",
          number: 2,
          title: "Plan work",
          body: "",
          url: "https://github.com/empotts/velorank/issues/2"
        }
      },
      {
        projectItemId: "item-2",
        projectId: "project-1",
        statusFieldId: "status",
        statusOptionIds: {
          Ready: "ready",
          "In progress": "progress",
          "In review": "review",
          Blocked: "blocked",
          Done: "done"
        },
        status: "Ready",
        issue: {
          owner: "empotts",
          repo: "glide",
          number: 5,
          title: "Improve setup",
          body: "",
          url: "https://github.com/empotts/glide/issues/5"
        }
      }
    ]
  };
}

test("setup writes config for isolated automation repos and can clone missing repos", async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "glide-setup-"));
  const reposRoot = path.join(tempDir, ".glide", "repos");
  const existingRepoPath = path.join(reposRoot, "empotts", "velorank");
  const git = new FakeSetupGit();
  git.matchingPaths.add(path.resolve(existingRepoPath));

  const wizard = new SetupWizard(
    new FakeSetupGitHub(makeSnapshot()),
    git,
    new FakePrompter(["empotts", "1", "empotts"]),
    {},
    tempDir
  );

  const result = await wizard.run();
  const config = readConfigFile(path.join(tempDir, ".glide", "config.json"));

  assert.equal(result.ok, true);
  assert.ok(config);
  assert.equal(config?.projectNumber, 1);
  assert.equal(config?.repos.length, 2);
  assert.equal(config?.repos[0]?.repo, "glide");
  assert.equal(config?.repos[1]?.repo, "velorank");
  assert.deepEqual(git.cloned, [path.join(reposRoot, "empotts", "glide")]);
  assert.equal(config?.repos[0]?.localPath, path.join(reposRoot, "empotts", "glide"));
  assert.equal(config?.repos[1]?.localPath, path.join(reposRoot, "empotts", "velorank"));

  fs.rmSync(tempDir, { recursive: true, force: true });
});

test("setup migrates existing manual repo paths into isolated automation clones", async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "glide-setup-"));
  const configPath = path.join(tempDir, ".glide", "config.json");
  const oldManualPath = path.join(tempDir, "manual", "velorank");
  writeConfigFile(configPath, {
    projectOwner: "empotts",
    projectNumber: 1,
    repos: [{ owner: "empotts", repo: "velorank", localPath: oldManualPath }]
  });

  const git = new FakeSetupGit();
  const prompter = new FakePrompter(["empotts", "1", "empotts"]);
  const wizard = new SetupWizard(new FakeSetupGitHub(makeSnapshot()), git, prompter, {}, tempDir);

  const result = await wizard.run();
  const config = readConfigFile(configPath);
  const reposRoot = path.join(tempDir, ".glide", "repos");
  const worktreesRoot = path.join(tempDir, ".glide", "worktrees");

  assert.equal(result.ok, true);
  assert.ok(config);
  assert.equal(config?.repos.length, 2);
  assert.equal(config?.repos.find((repo) => repo.repo === "velorank")?.localPath, path.join(reposRoot, "empotts", "velorank"));
  assert.deepEqual(git.cleaned, [{ repoPath: path.resolve(oldManualPath), managedWorktreesRoot: path.resolve(worktreesRoot) }]);
  assert.ok(result.lines.some((line) => line.includes("Migrated empotts/velorank")));

  fs.rmSync(tempDir, { recursive: true, force: true });
});

test("setup stops early when project scope is missing", async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "glide-setup-"));
  const github = new FakeSetupGitHub(makeSnapshot(), [
    { name: "gh CLI", ok: true, detail: "Found gh in PATH." },
    { name: "GitHub auth", ok: true, detail: "gh is authenticated." },
    { name: "GitHub project scope", ok: false, detail: "Missing project scope. Run `gh auth refresh -s project`." }
  ]);
  const wizard = new SetupWizard(github, new FakeSetupGit(), new FakePrompter([]), {}, tempDir);

  const result = await wizard.run();

  assert.equal(result.ok, false);
  assert.ok(result.lines.some((line) => line.includes("Missing project scope")));

  fs.rmSync(tempDir, { recursive: true, force: true });
});

test("setup succeeds when Blocked status is absent", async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "glide-setup-"));
  const snapshot = makeSnapshot();
  delete snapshot.statusOptionIds.Blocked;
  for (const item of snapshot.items) {
    delete item.statusOptionIds.Blocked;
  }

  const git = new FakeSetupGit();
  const existingRepoPath = path.join(tempDir, ".glide", "repos", "empotts", "velorank");
  const otherRepoPath = path.join(tempDir, ".glide", "repos", "empotts", "glide");
  git.matchingPaths.add(path.resolve(existingRepoPath));
  git.matchingPaths.add(path.resolve(otherRepoPath));

  const wizard = new SetupWizard(
    new FakeSetupGitHub(snapshot),
    git,
    new FakePrompter(["empotts", "1", "empotts"]),
    {},
    tempDir
  );

  const result = await wizard.run();

  assert.equal(result.ok, true);
  assert.ok(result.lines.some((line) => line.includes("Optional status missing: Blocked")));

  fs.rmSync(tempDir, { recursive: true, force: true });
});
