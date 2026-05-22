import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { getConfigPath, getReposRoot, getWorktreesRoot, loadConfig, readConfigFile, writeConfigFile } from "./config.js";

function missingConfigPath() {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "glide-config-missing-"));
  const configPath = path.join(tempDir, "config.json");
  fs.rmSync(tempDir, { recursive: true, force: true });
  return configPath;
}

test("loadConfig parses shared project env shape", () => {
  const config = loadConfig({
    GLIDE_CONFIG_PATH: missingConfigPath(),
    GLIDE_PROJECT_JSON: JSON.stringify({
      projectOwner: "empotts",
      projectNumber: 1,
      repos: [
        { owner: "empotts", repo: "velorank", localPath: "/tmp/velorank" },
        { owner: "empotts", repo: "glide", localPath: "/tmp/glide" }
      ]
    }),
    GLIDE_ALLOWED_USERS: "empotts"
  });

  assert.equal(config.project.projectOwner, "empotts");
  assert.equal(config.project.repos.length, 2);
  assert.equal(config.project.repos[1].repo, "glide");
  assert.equal(config.reposRoot, path.resolve(".glide/repos"));
  assert.equal(config.worktreesRoot, path.resolve(".glide/worktrees"));
  assert.equal(config.codexModel, "gpt-5.3-codex");
  assert.equal(config.codexReasoningEffort, "medium");
  assert.equal(config.maxConcurrency, 1);
  assert.equal(config.retryBaseDelaySeconds, 30);
  assert.equal(config.retryMaxDelaySeconds, 900);
  assert.equal(config.retryMaxAttempts, 5);
  assert.equal(config.statusPolicy.ready, "Ready");
  assert.equal(config.statusPolicy.inProgress, "In Progress");
  assert.equal(config.commandPolicy.close, "/glide close");
  assert.equal(config.commandPolicy.revise, "/glide revise");
});

test("loadConfig reads .glide/config.json before env project config and keeps env runtime overrides", () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "glide-config-"));
  const configPath = path.join(tempDir, ".glide", "config.json");
  writeConfigFile(configPath, {
    projectOwner: "empotts",
    projectNumber: 7,
    repos: [{ owner: "empotts", repo: "velorank", localPath: path.join(tempDir, "velorank") }],
    allowedUsers: ["empotts", "octocat"]
  });

  const previousCwd = process.cwd();
  process.chdir(tempDir);

  try {
    const config = loadConfig({
      GLIDE_PROJECT_JSON: JSON.stringify({
        projectOwner: "ignored",
        projectNumber: 9,
        repos: [{ owner: "ignored", repo: "ignored", localPath: "/tmp/ignored" }]
      }),
      GLIDE_POLL_INTERVAL_SECONDS: "15",
      GLIDE_ALLOWED_USERS: "empotts",
      GLIDE_REPOS_ROOT: path.join(tempDir, "automation-repos"),
      GLIDE_WORKTREES_ROOT: path.join(tempDir, "automation-worktrees")
    });

    assert.equal(fs.realpathSync.native(config.configPath), fs.realpathSync.native(configPath));
    assert.equal(config.project.projectNumber, 7);
    assert.equal(config.project.repos[0].repo, "velorank");
    assert.equal(config.pollIntervalSeconds, 15);
    assert.equal(config.reposRoot, path.join(tempDir, "automation-repos"));
    assert.equal(config.worktreesRoot, path.join(tempDir, "automation-worktrees"));
    assert.deepEqual(config.allowedUsers, ["empotts"]);
    assert.equal(config.codexModel, "gpt-5.3-codex");
    assert.equal(config.codexReasoningEffort, "medium");
    assert.equal(config.maxConcurrency, 1);
    assert.equal(config.retryMaxAttempts, 5);
    assert.equal(config.statusPolicy.done, "Done");
    assert.equal(config.commandPolicy.pause, "/glide pause");
  } finally {
    process.chdir(previousCwd);
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test("loadConfig uses runtime defaults from config file when env is not set", () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "glide-config-runtime-"));
  const configPath = path.join(tempDir, ".glide", "config.json");
  writeConfigFile(configPath, {
    projectOwner: "empotts",
    projectNumber: 7,
    repos: [{ owner: "empotts", repo: "velorank", localPath: path.join(tempDir, "velorank") }],
    runtime: {
      pollIntervalSeconds: 42,
      maxConcurrency: 3,
      retryBaseDelaySeconds: 10,
      retryMaxDelaySeconds: 100,
      retryMaxAttempts: 9,
      codexModel: "gpt-5.4",
      codexReasoningEffort: "high",
      codexSearch: true,
      statusPolicy: {
        ready: "Ready For Work",
        inProgress: "Working",
        inReview: "QA",
        done: "Closed",
        blocked: "On Hold"
      },
      commandPolicy: {
        close: "/sym close",
        revise: "/sym revise",
        pause: "/sym pause",
        resume: "/sym resume",
        retry: "/sym retry"
      }
    }
  });

  const previousCwd = process.cwd();
  process.chdir(tempDir);
  try {
    const config = loadConfig();
    assert.equal(config.pollIntervalSeconds, 42);
    assert.equal(config.maxConcurrency, 3);
    assert.equal(config.retryBaseDelaySeconds, 10);
    assert.equal(config.retryMaxDelaySeconds, 100);
    assert.equal(config.retryMaxAttempts, 9);
    assert.equal(config.codexModel, "gpt-5.4");
    assert.equal(config.codexReasoningEffort, "high");
    assert.equal(config.codexSearch, true);
    assert.equal(config.statusPolicy.inProgress, "Working");
    assert.equal(config.commandPolicy.retry, "/sym retry");
  } finally {
    process.chdir(previousCwd);
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test("loadConfig accepts legacy GLIDE_PROJECTS_JSON when all entries share one project", () => {
  const config = loadConfig({
    GLIDE_CONFIG_PATH: missingConfigPath(),
    GLIDE_PROJECTS_JSON: JSON.stringify([
      {
        owner: "empotts",
        repo: "velorank",
        projectOwner: "empotts",
        projectNumber: 1,
        localPath: "/tmp/velorank"
      },
      {
        owner: "empotts",
        repo: "glide",
        projectOwner: "empotts",
        projectNumber: 1,
        localPath: "/tmp/glide"
      }
    ])
  });

  assert.equal(config.project.projectNumber, 1);
  assert.equal(config.project.repos.length, 2);
  assert.equal(config.reposRoot, path.resolve(".glide/repos"));
  assert.equal(config.codexModel, "gpt-5.3-codex");
  assert.equal(config.codexReasoningEffort, "medium");
  assert.equal(config.maxConcurrency, 1);
  assert.equal(config.retryMaxAttempts, 5);
  assert.equal(config.statusPolicy.blocked, "Blocked");
  assert.equal(config.commandPolicy.retry, "/glide retry");
});

test("loadConfig rejects legacy config that points at multiple projects", () => {
  assert.throws(
    () =>
      loadConfig({
        GLIDE_CONFIG_PATH: missingConfigPath(),
        GLIDE_PROJECTS_JSON: JSON.stringify([
          {
            owner: "empotts",
            repo: "velorank",
            projectOwner: "empotts",
            projectNumber: 1,
            localPath: "/tmp/velorank"
          },
          {
            owner: "empotts",
            repo: "glide",
            projectOwner: "empotts",
            projectNumber: 2,
            localPath: "/tmp/glide"
          }
        ])
      }),
    /one shared project/
  );
});

test("writeConfigFile persists and readConfigFile reloads normalized config", () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "glide-config-"));
  const configPath = path.join(tempDir, ".glide", "config.json");

  writeConfigFile(configPath, {
    projectOwner: "empotts",
    projectNumber: 1,
    repos: [{ owner: "empotts", repo: "glide", localPath: "./repo" }]
  });

  const loaded = readConfigFile(configPath);

  assert.ok(loaded);
  assert.equal(loaded?.projectOwner, "empotts");
  assert.equal(loaded?.repos[0]?.localPath, path.resolve("./repo"));

  fs.rmSync(tempDir, { recursive: true, force: true });
});

test("getConfigPath honors GLIDE_CONFIG_PATH", () => {
  assert.equal(
    getConfigPath({ GLIDE_CONFIG_PATH: "/tmp/custom-glide.json" }, "/tmp/work"),
    "/tmp/custom-glide.json"
  );
});

test("repos and worktrees roots honor environment overrides", () => {
  assert.equal(getReposRoot({ GLIDE_REPOS_ROOT: "/tmp/repos" }, "/tmp/work"), "/tmp/repos");
  assert.equal(getWorktreesRoot({ GLIDE_WORKTREES_ROOT: "/tmp/worktrees" }, "/tmp/work"), "/tmp/worktrees");
});

test("loadConfig reads workflow prompt template from WORKFLOW.md", () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "glide-workflow-"));
  const workflowPath = path.join(tempDir, "WORKFLOW.md");
  fs.writeFileSync(
    workflowPath,
    `---
orchestrator.poll_interval_seconds: 22
orchestrator.retry_max_attempts: 2
policy.status.ready: Ready For Work
policy.status.in_progress: Working
policy.status.in_review: QA
policy.status.done: Closed
policy.status.blocked: On Hold
policy.command.close: /sym close
policy.command.revise: /sym revise
policy.command.pause: /sym pause
policy.command.resume: /sym resume
policy.command.retry: /sym retry
---
You must follow this policy.
`
  );

  const config = loadConfig({
    GLIDE_CONFIG_PATH: missingConfigPath(),
    GLIDE_WORKFLOW_PATH: workflowPath,
    GLIDE_PROJECT_JSON: JSON.stringify({
      projectOwner: "empotts",
      projectNumber: 1,
      repos: [{ owner: "empotts", repo: "glide", localPath: "/tmp/glide" }]
    })
  });

  assert.equal(config.pollIntervalSeconds, 22);
  assert.equal(config.retryMaxAttempts, 2);
  assert.match(config.workflowPromptTemplate ?? "", /You must follow this policy/);
  assert.equal(config.statusPolicy.ready, "Ready For Work");
  assert.equal(config.statusPolicy.inProgress, "Working");
  assert.equal(config.statusPolicy.inReview, "QA");
  assert.equal(config.statusPolicy.done, "Closed");
  assert.equal(config.statusPolicy.blocked, "On Hold");
  assert.equal(config.commandPolicy.close, "/sym close");
  assert.equal(config.commandPolicy.revise, "/sym revise");
  assert.equal(config.commandPolicy.pause, "/sym pause");
  assert.equal(config.commandPolicy.resume, "/sym resume");
  assert.equal(config.commandPolicy.retry, "/sym retry");
  fs.rmSync(tempDir, { recursive: true, force: true });
});
