import fs from "node:fs";
import path from "node:path";

import type {
  GlideCommandPolicy,
  GlideConfig,
  GlideFileConfig,
  GlideStatusPolicy,
  RepoMapping,
  WatchedProjectConfig
} from "./types.js";
import { readWorkflowMarkdown, workflowNumber } from "./workflow.js";

function parseRepo(candidate: Record<string, unknown>, context: string): RepoMapping {
  const required = ["owner", "repo", "localPath"] as const;

  for (const key of required) {
    if (!(key in candidate)) {
      throw new Error(`${context} is missing ${key}.`);
    }
  }

  if (
    typeof candidate.owner !== "string" ||
    typeof candidate.repo !== "string" ||
    typeof candidate.localPath !== "string"
  ) {
    throw new Error(`${context} has invalid field types.`);
  }

  return {
    owner: candidate.owner,
    repo: candidate.repo,
    localPath: path.resolve(candidate.localPath)
  };
}

function parseAllowedUsers(candidate: unknown, context: string) {
  if (candidate === undefined) {
    return undefined;
  }

  if (!Array.isArray(candidate) || !candidate.every((entry) => typeof entry === "string")) {
    throw new Error(`${context} must be an array of strings.`);
  }

  return candidate.map((entry) => entry.trim()).filter(Boolean);
}

function parseProjectObject(candidate: Record<string, unknown>, context: string): GlideFileConfig {
  if (typeof candidate.projectOwner !== "string" || typeof candidate.projectNumber !== "number") {
    throw new Error(`${context} must include projectOwner and projectNumber.`);
  }

  if (!Array.isArray(candidate.repos)) {
    throw new Error(`${context} must include a repos array.`);
  }

  const runtime = candidate.runtime;
  if (runtime !== undefined && (!runtime || typeof runtime !== "object" || Array.isArray(runtime))) {
    throw new Error(`${context} runtime must be an object when provided.`);
  }

  return {
    projectOwner: candidate.projectOwner,
    projectNumber: candidate.projectNumber,
    repos: candidate.repos.map((entry, index) => {
      if (!entry || typeof entry !== "object") {
        throw new Error(`${context} repo entry ${index} must be an object.`);
      }

      return parseRepo(entry as Record<string, unknown>, `${context} repo entry ${index}`);
    }),
    allowedUsers: parseAllowedUsers(candidate.allowedUsers, `${context} allowedUsers`),
    runtime: runtime as GlideFileConfig["runtime"]
  };
}

export function getConfigPath(env: NodeJS.ProcessEnv = process.env, cwd = process.cwd()) {
  return path.resolve(env.GLIDE_CONFIG_PATH ?? path.join(cwd, ".glide", "config.json"));
}

export function getReposRoot(env: NodeJS.ProcessEnv = process.env, cwd = process.cwd()) {
  return path.resolve(env.GLIDE_REPOS_ROOT ?? path.join(cwd, ".glide", "repos"));
}

export function getWorktreesRoot(env: NodeJS.ProcessEnv = process.env, cwd = process.cwd()) {
  return path.resolve(env.GLIDE_WORKTREES_ROOT ?? path.join(cwd, ".glide", "worktrees"));
}

export function readConfigFile(configPath: string): GlideFileConfig | undefined {
  if (!fs.existsSync(configPath)) {
    return undefined;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(configPath, "utf8"));
  } catch {
    throw new Error(`${configPath} must contain valid JSON.`);
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`${configPath} must contain one config object.`);
  }

  return parseProjectObject(parsed as Record<string, unknown>, `Config file ${configPath}`);
}

export function writeConfigFile(configPath: string, config: GlideFileConfig) {
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  fs.writeFileSync(
    configPath,
    `${JSON.stringify(
      {
        projectOwner: config.projectOwner,
        projectNumber: config.projectNumber,
        repos: config.repos.map((repo) => ({
          owner: repo.owner,
          repo: repo.repo,
          localPath: path.resolve(repo.localPath)
        })),
        ...(config.runtime ? { runtime: config.runtime } : {}),
        ...(config.allowedUsers?.length ? { allowedUsers: config.allowedUsers } : {})
      },
      null,
      2
    )}\n`
  );
}

export function parseProjectConfigFromEnv(env: NodeJS.ProcessEnv = process.env): GlideFileConfig {
  const raw = env.GLIDE_PROJECT_JSON ?? env.GLIDE_PROJECTS_JSON;

  if (!raw) {
    throw new Error("No Glide project config found. Run `glide setup` or set GLIDE_PROJECT_JSON.");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("GLIDE_PROJECT_JSON must be valid JSON.");
  }

  if (Array.isArray(parsed)) {
    if (parsed.length === 0) {
      throw new Error("Legacy GLIDE_PROJECTS_JSON must be a non-empty array.");
    }

    const legacyEntries = parsed.map((entry, index) => {
      if (!entry || typeof entry !== "object") {
        throw new Error(`Legacy project entry ${index} must be an object.`);
      }

      const candidate = entry as Record<string, unknown>;
      if (typeof candidate.projectOwner !== "string" || typeof candidate.projectNumber !== "number") {
        throw new Error(`Legacy project entry ${index} must include projectOwner and projectNumber.`);
      }

      return {
        projectOwner: candidate.projectOwner,
        projectNumber: candidate.projectNumber,
        repo: parseRepo(candidate, `Legacy project entry ${index}`)
      };
    });

    const projectOwner = legacyEntries[0].projectOwner;
    const projectNumber = legacyEntries[0].projectNumber;
    const mixedProject = legacyEntries.some(
      (entry) => entry.projectOwner !== projectOwner || entry.projectNumber !== projectNumber
    );

    if (mixedProject) {
      throw new Error(
        "Legacy GLIDE_PROJECTS_JSON must point at one shared project. Use GLIDE_PROJECT_JSON for the new format."
      );
    }

    return {
      projectOwner,
      projectNumber,
      repos: legacyEntries.map((entry) => entry.repo)
    };
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("GLIDE_PROJECT_JSON must be an object.");
  }

  return parseProjectObject(parsed as Record<string, unknown>, "GLIDE_PROJECT_JSON");
}

function loadProjectConfig(env: NodeJS.ProcessEnv, configPath: string) {
  return readConfigFile(configPath) ?? parseProjectConfigFromEnv(env);
}

function workflowString(workflow: ReturnType<typeof readWorkflowMarkdown> | undefined, key: string, fallback: string) {
  const value = workflow?.config[key];
  return typeof value === "string" && value.trim() ? value.trim() : fallback;
}

function loadStatusPolicy(
  env: NodeJS.ProcessEnv,
  workflow: ReturnType<typeof readWorkflowMarkdown> | undefined
): GlideStatusPolicy {
  return {
    ready: env.GLIDE_STATUS_READY ?? workflowString(workflow, "policy.status.ready", "Ready"),
    inProgress: env.GLIDE_STATUS_IN_PROGRESS ?? workflowString(workflow, "policy.status.in_progress", "In Progress"),
    inReview: env.GLIDE_STATUS_IN_REVIEW ?? workflowString(workflow, "policy.status.in_review", "In Review"),
    done: env.GLIDE_STATUS_DONE ?? workflowString(workflow, "policy.status.done", "Done"),
    blocked: env.GLIDE_STATUS_BLOCKED ?? workflowString(workflow, "policy.status.blocked", "Blocked")
  };
}

function loadCommandPolicy(
  env: NodeJS.ProcessEnv,
  workflow: ReturnType<typeof readWorkflowMarkdown> | undefined
): GlideCommandPolicy {
  return {
    close: env.GLIDE_COMMAND_CLOSE ?? workflowString(workflow, "policy.command.close", "/glide close"),
    revise: env.GLIDE_COMMAND_REVISE ?? workflowString(workflow, "policy.command.revise", "/glide revise"),
    pause: env.GLIDE_COMMAND_PAUSE ?? workflowString(workflow, "policy.command.pause", "/glide pause"),
    resume: env.GLIDE_COMMAND_RESUME ?? workflowString(workflow, "policy.command.resume", "/glide resume"),
    retry: env.GLIDE_COMMAND_RETRY ?? workflowString(workflow, "policy.command.retry", "/glide retry")
  };
}

export function toWatchedProjectConfig(config: GlideFileConfig): WatchedProjectConfig {
  return {
    projectOwner: config.projectOwner,
    projectNumber: config.projectNumber,
    repos: config.repos
  };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): GlideConfig {
  const cwd = process.cwd();
  const configPath = getConfigPath(env, cwd);
  const projectConfig = loadProjectConfig(env, configPath);
  const runtime = projectConfig.runtime ?? {};
  const workflowPath = path.resolve(env.GLIDE_WORKFLOW_PATH ?? runtime.workflowPath ?? path.join(cwd, "WORKFLOW.md"));
  const workflow = fs.existsSync(workflowPath) ? readWorkflowMarkdown(workflowPath) : undefined;
  const pollIntervalSeconds = Number(
    env.GLIDE_POLL_INTERVAL_SECONDS ??
      runtime.pollIntervalSeconds ??
      workflowNumber(workflow, "orchestrator.poll_interval_seconds", 60)
  );
  const maxConcurrency = Number(
    env.GLIDE_MAX_CONCURRENCY ?? runtime.maxConcurrency ?? workflowNumber(workflow, "orchestrator.max_concurrency", 1)
  );
  const retryBaseDelaySeconds = Number(
    env.GLIDE_RETRY_BASE_DELAY_SECONDS ??
      runtime.retryBaseDelaySeconds ??
      workflowNumber(workflow, "orchestrator.retry_base_delay_seconds", 30)
  );
  const retryMaxDelaySeconds = Number(
    env.GLIDE_RETRY_MAX_DELAY_SECONDS ??
      runtime.retryMaxDelaySeconds ??
      workflowNumber(workflow, "orchestrator.retry_max_delay_seconds", 900)
  );
  const retryMaxAttempts = Number(
    env.GLIDE_RETRY_MAX_ATTEMPTS ?? runtime.retryMaxAttempts ?? workflowNumber(workflow, "orchestrator.retry_max_attempts", 5)
  );

  if (!Number.isFinite(pollIntervalSeconds) || pollIntervalSeconds <= 0) {
    throw new Error("GLIDE_POLL_INTERVAL_SECONDS must be a positive number.");
  }
  if (!Number.isFinite(maxConcurrency) || maxConcurrency <= 0) {
    throw new Error("GLIDE_MAX_CONCURRENCY must be a positive number.");
  }
  if (!Number.isFinite(retryMaxAttempts) || retryMaxAttempts < 0) {
    throw new Error("GLIDE_RETRY_MAX_ATTEMPTS must be a non-negative number.");
  }

  const allowedUsers = (env.GLIDE_ALLOWED_USERS ?? "")
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);

  const statusPolicy = loadStatusPolicy(env, workflow);
  const commandPolicy = loadCommandPolicy(env, workflow);

  return {
    configPath,
    workflowPath,
    project: toWatchedProjectConfig(projectConfig),
    pollIntervalSeconds,
    maxConcurrency,
    statePath: path.resolve(env.GLIDE_STATE_PATH ?? runtime.statePath ?? path.join(cwd, ".glide", "runtime.json")),
    reposRoot: path.resolve(env.GLIDE_REPOS_ROOT ?? runtime.reposRoot ?? path.join(cwd, ".glide", "repos")),
    worktreesRoot: path.resolve(env.GLIDE_WORKTREES_ROOT ?? runtime.worktreesRoot ?? path.join(cwd, ".glide", "worktrees")),
    retryBaseDelaySeconds,
    retryMaxDelaySeconds,
    retryMaxAttempts,
    workflowPromptTemplate: workflow?.promptTemplate,
    statusPolicy: {
      ready: env.GLIDE_STATUS_READY ?? runtime.statusPolicy?.ready ?? statusPolicy.ready,
      inProgress: env.GLIDE_STATUS_IN_PROGRESS ?? runtime.statusPolicy?.inProgress ?? statusPolicy.inProgress,
      inReview: env.GLIDE_STATUS_IN_REVIEW ?? runtime.statusPolicy?.inReview ?? statusPolicy.inReview,
      done: env.GLIDE_STATUS_DONE ?? runtime.statusPolicy?.done ?? statusPolicy.done,
      blocked: env.GLIDE_STATUS_BLOCKED ?? runtime.statusPolicy?.blocked ?? statusPolicy.blocked
    },
    commandPolicy: {
      close: env.GLIDE_COMMAND_CLOSE ?? runtime.commandPolicy?.close ?? commandPolicy.close,
      revise: env.GLIDE_COMMAND_REVISE ?? runtime.commandPolicy?.revise ?? commandPolicy.revise,
      pause: env.GLIDE_COMMAND_PAUSE ?? runtime.commandPolicy?.pause ?? commandPolicy.pause,
      resume: env.GLIDE_COMMAND_RESUME ?? runtime.commandPolicy?.resume ?? commandPolicy.resume,
      retry: env.GLIDE_COMMAND_RETRY ?? runtime.commandPolicy?.retry ?? commandPolicy.retry
    },
    allowedUsers: allowedUsers.length
      ? allowedUsers
      : projectConfig.allowedUsers?.length
        ? projectConfig.allowedUsers
        : [projectConfig.projectOwner],
    codexModel: env.GLIDE_CODEX_MODEL ?? runtime.codexModel ?? "gpt-5.3-codex",
    codexProfile: env.GLIDE_CODEX_PROFILE ?? runtime.codexProfile,
    codexReasoningEffort: env.GLIDE_CODEX_REASONING_EFFORT ?? runtime.codexReasoningEffort ?? "medium",
    codexSearch:
      env.GLIDE_CODEX_SEARCH !== undefined
        ? env.GLIDE_CODEX_SEARCH === "1" || env.GLIDE_CODEX_SEARCH.toLowerCase() === "true"
        : runtime.codexSearch ?? false
  };
}
