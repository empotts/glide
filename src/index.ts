#!/usr/bin/env node
import "dotenv/config";

import { getWorktreesRoot, loadConfig } from "./config.js";
import { CodexClient } from "./codex.js";
import { GlideEngine } from "./engine.js";
import { GitClient } from "./git.js";
import { GhGitHubClient } from "./github.js";
import { StructuredLogger } from "./logger.js";
import { ConsolePrompter, SetupWizard } from "./setup.js";
import { StateStore } from "./state.js";
import { sleep } from "./util.js";

async function run() {
  const command = process.argv[2] ?? "doctor";
  const logPath = process.env.GLIDE_LOG_PATH;
  const logger = new StructuredLogger(logPath);
  const eventSink = (event: { event: string; message: string; [key: string]: unknown }) => {
    const { event: eventName, message, ...details } = event;
    logger.emit({
      level: "info",
      event: `orchestrator.${eventName}`,
      message,
      ...details
    });
  };

  if (command === "doctor") {
    const config = loadConfig();
    const engine = new GlideEngine(
      config,
      new GhGitHubClient(),
      new CodexClient(
        config.codexModel,
        config.codexProfile,
        config.codexReasoningEffort,
        config.codexSearch,
        config.workflowPromptTemplate
      ),
      new GitClient(config.worktreesRoot),
      eventSink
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
      new GitClient(getWorktreesRoot()),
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
        config.codexSearch,
        config.workflowPromptTemplate
      ),
      new GitClient(config.worktreesRoot),
      eventSink
    );
    const state = await stateStore.load();
    const result = await engine.syncOnce(state);
    await stateStore.save(result.state);
    logger.emit({
      level: result.summary.failures.length ? "warn" : "info",
      event: "sync.completed",
      message: "Sync loop completed",
      watchedProjects: result.summary.watchedProjects,
      runsCreated: result.summary.runsCreated,
      codingQueued: result.summary.codingQueued,
      codingRunsCompleted: result.summary.codingRunsCompleted,
      failures: result.summary.failures
    });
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
        config.codexSearch,
        config.workflowPromptTemplate
      ),
      new GitClient(config.worktreesRoot),
      eventSink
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
        config.codexSearch,
        config.workflowPromptTemplate
      ),
      new GitClient(config.worktreesRoot),
      eventSink
    );
    logger.emit({
      level: "info",
      event: "daemon.started",
      message: "Glide daemon started",
      pollIntervalSeconds: config.pollIntervalSeconds,
      maxConcurrency: config.maxConcurrency,
      workflowPath: config.workflowPath
    });

    while (true) {
      const state = await stateStore.load();
      const result = await engine.syncOnce(state);
      await stateStore.save(result.state);
      logger.emit({
        level: result.summary.failures.length ? "warn" : "info",
        event: "sync.completed",
        message: "Sync loop completed",
        watchedProjects: result.summary.watchedProjects,
        runsCreated: result.summary.runsCreated,
        codingQueued: result.summary.codingQueued,
        codingRunsCompleted: result.summary.codingRunsCompleted,
        failures: result.summary.failures
      });
      await sleep(config.pollIntervalSeconds * 1000);
    }
  }

  throw new Error(`Unknown command: ${command}`);
}

run().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
