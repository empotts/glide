import fs from "node:fs";
import path from "node:path";

import type { GlideConfig, GlideFileConfig, RepoMapping, WatchedProjectConfig } from "./types.js";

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

  return {
    projectOwner: candidate.projectOwner,
    projectNumber: candidate.projectNumber,
    repos: candidate.repos.map((entry, index) => {
      if (!entry || typeof entry !== "object") {
        throw new Error(`${context} repo entry ${index} must be an object.`);
      }

      return parseRepo(entry as Record<string, unknown>, `${context} repo entry ${index}`);
    }),
    allowedUsers: parseAllowedUsers(candidate.allowedUsers, `${context} allowedUsers`)
  };
}

export function getConfigPath(env: NodeJS.ProcessEnv = process.env, cwd = process.cwd()) {
  return path.resolve(env.GLIDE_CONFIG_PATH ?? path.join(cwd, ".glide", "config.json"));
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
  const pollIntervalSeconds = Number(env.GLIDE_POLL_INTERVAL_SECONDS ?? "60");

  if (!Number.isFinite(pollIntervalSeconds) || pollIntervalSeconds <= 0) {
    throw new Error("GLIDE_POLL_INTERVAL_SECONDS must be a positive number.");
  }

  const allowedUsers = (env.GLIDE_ALLOWED_USERS ?? "")
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);

  return {
    configPath,
    project: toWatchedProjectConfig(projectConfig),
    pollIntervalSeconds,
    statePath: path.resolve(env.GLIDE_STATE_PATH ?? path.join(cwd, ".glide", "runtime.json")),
    worktreesRoot: path.resolve(env.GLIDE_WORKTREES_ROOT ?? path.join(cwd, ".glide", "worktrees")),
    allowedUsers: allowedUsers.length
      ? allowedUsers
      : projectConfig.allowedUsers?.length
        ? projectConfig.allowedUsers
        : [projectConfig.projectOwner],
    codexModel: env.GLIDE_CODEX_MODEL ?? "gpt-5.3-codex",
    codexProfile: env.GLIDE_CODEX_PROFILE,
    codexReasoningEffort: env.GLIDE_CODEX_REASONING_EFFORT ?? "medium",
    codexSearch: env.GLIDE_CODEX_SEARCH === "1"
  };
}
