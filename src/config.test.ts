import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { getConfigPath, loadConfig, readConfigFile, writeConfigFile } from "./config.js";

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
  assert.equal(config.codexModel, "gpt-5.3-codex");
  assert.equal(config.codexReasoningEffort, "medium");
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
      GLIDE_ALLOWED_USERS: "empotts"
    });

    assert.equal(fs.realpathSync.native(config.configPath), fs.realpathSync.native(configPath));
    assert.equal(config.project.projectNumber, 7);
    assert.equal(config.project.repos[0].repo, "velorank");
    assert.equal(config.pollIntervalSeconds, 15);
    assert.deepEqual(config.allowedUsers, ["empotts"]);
    assert.equal(config.codexModel, "gpt-5.3-codex");
    assert.equal(config.codexReasoningEffort, "medium");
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
  assert.equal(config.codexModel, "gpt-5.3-codex");
  assert.equal(config.codexReasoningEffort, "medium");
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
