import fs from "node:fs/promises";
import path from "node:path";

import type { DoctorCheck, GitPort, IssueRef, RepoMapping, RepoTarget, WorktreeInfo } from "./types.js";
import { repoKey, runCommand, slugify } from "./util.js";

function normalizeRemoteUrl(remoteUrl: string) {
  const trimmed = remoteUrl.trim().replace(/\.git$/, "").replace(/\/$/, "");

  if (trimmed.startsWith("git@github.com:")) {
    return trimmed.slice("git@github.com:".length).toLowerCase();
  }

  if (trimmed.startsWith("ssh://git@github.com/")) {
    return trimmed.slice("ssh://git@github.com/".length).toLowerCase();
  }

  if (trimmed.startsWith("https://github.com/")) {
    return trimmed.slice("https://github.com/".length).toLowerCase();
  }

  return trimmed.toLowerCase();
}

async function listDirectories(root: string, maxDepth: number, acc: string[] = [], depth = 0): Promise<string[]> {
  let entries;
  try {
    entries = await fs.readdir(root, { withFileTypes: true });
  } catch {
    return acc;
  }

  for (const entry of entries) {
    if (!entry.isDirectory()) {
      continue;
    }

    if (entry.name === ".git" || entry.name === "node_modules" || entry.name.startsWith(".")) {
      continue;
    }

    const fullPath = path.join(root, entry.name);
    acc.push(fullPath);

    if (depth < maxDepth) {
      await listDirectories(fullPath, maxDepth, acc, depth + 1);
    }
  }

  return acc;
}

function isPathInside(childPath: string, parentPath: string) {
  const relative = path.relative(parentPath, childPath);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

export class GitClient implements GitPort {
  constructor(private readonly worktreesRoot: string) {}

  async doctor(repos: RepoMapping[]): Promise<DoctorCheck[]> {
    const checks: DoctorCheck[] = [];

    for (const project of repos) {
      try {
        await runCommand("git", ["-C", project.localPath, "rev-parse", "--is-inside-work-tree"]);
        checks.push({
          name: `Repo checkout ${project.owner}/${project.repo}`,
          ok: true,
          detail: `${project.localPath} is a git repository.`
        });
      } catch (error) {
        checks.push({
          name: `Repo checkout ${project.owner}/${project.repo}`,
          ok: false,
          detail: error instanceof Error ? error.message : "Not a valid git checkout."
        });
      }
    }

    return checks;
  }

  async matchesRepoCheckout(repoPath: string, repo: RepoTarget): Promise<boolean> {
    try {
      const { stdout } = await runCommand("git", ["-C", repoPath, "remote", "get-url", "origin"]);
      return normalizeRemoteUrl(stdout) === repoKey(repo.owner, repo.repo).toLowerCase();
    } catch {
      return false;
    }
  }

  async findRepoCandidates(baseDirectory: string, repo: RepoTarget): Promise<string[]> {
    const candidates = await listDirectories(baseDirectory, 2);
    const matches: string[] = [];

    for (const candidate of candidates) {
      if (path.basename(candidate) !== repo.repo) {
        continue;
      }

      if (await this.matchesRepoCheckout(candidate, repo)) {
        matches.push(path.resolve(candidate));
      }
    }

    return Array.from(new Set(matches)).sort();
  }

  async cloneRepo(baseDirectory: string, repo: RepoTarget): Promise<string> {
    await fs.mkdir(baseDirectory, { recursive: true });
    const targetPath = path.join(baseDirectory, repo.repo);
    await runCommand("gh", ["repo", "clone", repoKey(repo.owner, repo.repo), targetPath]);
    return targetPath;
  }

  async cleanupManagedWorktrees(repoPath: string, managedWorktreesRoot: string): Promise<string[]> {
    const { stdout } = await runCommand("git", ["-C", repoPath, "worktree", "list", "--porcelain"]);
    const managedRoot = path.resolve(managedWorktreesRoot);
    const repoRoot = path.resolve(repoPath);
    const removed: string[] = [];

    for (const block of stdout.split("\n\n")) {
      const worktreeLine = block
        .split("\n")
        .map((line) => line.trim())
        .find((line) => line.startsWith("worktree "));

      if (!worktreeLine) {
        continue;
      }

      const worktreePath = path.resolve(worktreeLine.slice("worktree ".length).trim());
      if (worktreePath === repoRoot || !isPathInside(worktreePath, managedRoot)) {
        continue;
      }

      await runCommand("git", ["-C", repoPath, "worktree", "remove", "--force", worktreePath]);
      removed.push(worktreePath);
    }

    if (removed.length) {
      await runCommand("git", ["-C", repoPath, "worktree", "prune"]);
    }

    return removed;
  }

  async prepareWorktree(project: RepoMapping, issue: IssueRef): Promise<WorktreeInfo> {
    const baseBranch = (
      await runCommand("gh", [
        "repo",
        "view",
        `${project.owner}/${project.repo}`,
        "--json",
        "defaultBranchRef",
        "--jq",
        ".defaultBranchRef.name"
      ])
    ).stdout.trim();

    const branchName = `codex/${issue.number}-${slugify(issue.title)}`;
    const worktreePath = path.join(this.worktreesRoot, `${project.owner}-${project.repo}`, String(issue.number));
    await fs.mkdir(path.dirname(worktreePath), { recursive: true });

    try {
      await runCommand("git", ["-C", worktreePath, "status"]);
      return { branchName, worktreePath, baseBranch };
    } catch {
      await runCommand("git", ["-C", project.localPath, "fetch", "origin", baseBranch]);
      await runCommand("git", [
        "-C",
        project.localPath,
        "worktree",
        "add",
        "-B",
        branchName,
        worktreePath,
        `origin/${baseBranch}`
      ]);
      return { branchName, worktreePath, baseBranch };
    }
  }

  async commitAndPush(project: RepoMapping, issue: IssueRef, worktree: WorktreeInfo): Promise<boolean> {
    const status = await runCommand("git", ["-C", worktree.worktreePath, "status", "--porcelain"]);

    if (status.stdout.trim()) {
      await runCommand("git", ["-C", worktree.worktreePath, "add", "-A"]);
      await runCommand("git", [
        "-C",
        worktree.worktreePath,
        "commit",
        "-m",
        `Implement #${issue.number}: ${issue.title}`
      ]);
    }

    try {
      await runCommand("git", ["-C", worktree.worktreePath, "push", "-u", "origin", worktree.branchName]);
    } catch (error) {
      if (error instanceof Error && error.message.includes("Everything up-to-date")) {
        return true;
      }
      throw error;
    }

    return true;
  }
}
