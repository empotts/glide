#!/usr/bin/env node
import "dotenv/config";

import path from "node:path";

import { loadConfig } from "./config.js";
import { CodexClient } from "./codex.js";
import { GlideEngine } from "./engine.js";
import { GitClient } from "./git.js";
import { GhGitHubClient } from "./github.js";
import { ConsolePrompter, SetupWizard } from "./setup.js";
import { StateStore } from "./state.js";
import { sleep } from "./util.js";

async function run() {
  const command = process.argv[2] ?? "doctor";

  if (command === "doctor") {
    const config = loadConfig();
    const engine = new GlideEngine(
      config,
      new GhGitHubClient(),
      new CodexClient(
        config.codexModel,
        config.codexProfile,
        config.codexReasoningEffort,
        config.codexSearch
      ),
      new GitClient(config.worktreesRoot)
    );
    const result = await engine.doctor();
    for (const line of result.lines) {
      console.log(line);
    }
    process.exitCode = result.ok ? 0 : 1;
    return;
  }

  if (command === "setup") {
    const prompter = new ConsolePrompter();
    const wizard = new SetupWizard(
      new GhGitHubClient(),
      new GitClient(loadConfigDefaultsWorktreesRoot()),
      prompter
    );
    const result = await wizard.run();
    for (const line of result.lines) {
      console.log(line);
    }
    process.exitCode = result.ok ? 0 : 1;
    return;
  }

  if (command === "sync") {
    const config = loadConfig();
    const stateStore = new StateStore(config.statePath);
    const engine = new GlideEngine(
      config,
      new GhGitHubClient(),
      new CodexClient(
        config.codexModel,
        config.codexProfile,
        config.codexReasoningEffort,
        config.codexSearch
      ),
      new GitClient(config.worktreesRoot)
    );
    const state = await stateStore.load();
    const result = await engine.syncOnce(state);
    await stateStore.save(result.state);
    console.log(JSON.stringify(result.summary, null, 2));
    process.exitCode = result.summary.failures.length ? 1 : 0;
    return;
  }

  if (command === "replay") {
    const config = loadConfig();
    const stateStore = new StateStore(config.statePath);
    const engine = new GlideEngine(
      config,
      new GhGitHubClient(),
      new CodexClient(
        config.codexModel,
        config.codexProfile,
        config.codexReasoningEffort,
        config.codexSearch
      ),
      new GitClient(config.worktreesRoot)
    );
    const rawIssueKey = process.argv[3];
    if (!rawIssueKey) {
      throw new Error("Usage: glide replay owner/repo#number");
    }

    const state = await stateStore.load();
    const updated = await engine.replayIssue(state, rawIssueKey);
    await stateStore.save(updated);
    console.log(`Replayed ${rawIssueKey}`);
    return;
  }

  if (command === "daemon") {
    const config = loadConfig();
    const stateStore = new StateStore(config.statePath);
    const engine = new GlideEngine(
      config,
      new GhGitHubClient(),
      new CodexClient(
        config.codexModel,
        config.codexProfile,
        config.codexReasoningEffort,
        config.codexSearch
      ),
      new GitClient(config.worktreesRoot)
    );
    console.log(`Glide daemon started. Polling every ${config.pollIntervalSeconds}s.`);

    while (true) {
      const state = await stateStore.load();
      const result = await engine.syncOnce(state);
      await stateStore.save(result.state);
      console.log(
        `[${new Date().toISOString()}] sync complete: ${result.summary.runsCreated} plans, ${result.summary.codingQueued} coding queued, ${result.summary.codingRunsCompleted} coding runs, ${result.summary.failures.length} failures`
      );
      await sleep(config.pollIntervalSeconds * 1000);
    }
  }

  throw new Error(`Unknown command: ${command}`);
}

function loadConfigDefaultsWorktreesRoot() {
  const cwd = process.cwd();
  return path.resolve(process.env.GLIDE_WORKTREES_ROOT ?? `${cwd}/.glide/worktrees`);
}

run().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
