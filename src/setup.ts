import path from "node:path";
import { stdin as input, stdout as output } from "node:process";
import { createInterface } from "node:readline/promises";

import { getConfigPath, parseProjectConfigFromEnv, readConfigFile, writeConfigFile } from "./config.js";
import type {
  DoctorCheck,
  GitHubPort,
  GitPort,
  GlideFileConfig,
  ProjectSnapshot,
  RepoMapping,
  RepoTarget
} from "./types.js";
import { repoKey, statusMatches } from "./util.js";

const REQUIRED_STATUSES = ["Ready", "In progress", "In review", "Done"] as const;

export interface SetupPrompter {
  ask(prompt: string, defaultValue?: string): Promise<string>;
  confirm(prompt: string, defaultValue?: boolean): Promise<boolean>;
  choose(prompt: string, options: string[], defaultIndex?: number): Promise<number>;
  log(line: string): void;
  close(): void | Promise<void>;
}

export interface SetupResult {
  ok: boolean;
  lines: string[];
  configPath: string;
  config?: GlideFileConfig;
}

export class ConsolePrompter implements SetupPrompter {
  private readonly readline = createInterface({ input, output });

  async ask(prompt: string, defaultValue?: string) {
    const suffix = defaultValue ? ` [${defaultValue}]` : "";
    const value = (await this.readline.question(`${prompt}${suffix}: `)).trim();
    return value || defaultValue || "";
  }

  async confirm(prompt: string, defaultValue = true) {
    const suffix = defaultValue ? " [Y/n]" : " [y/N]";
    const value = (await this.readline.question(`${prompt}${suffix}: `)).trim().toLowerCase();

    if (!value) {
      return defaultValue;
    }

    return value === "y" || value === "yes";
  }

  async choose(prompt: string, options: string[], defaultIndex = 0) {
    this.log(prompt);
    options.forEach((option, index) => {
      this.log(`  ${index + 1}. ${option}`);
    });

    while (true) {
      const fallback = String(defaultIndex + 1);
      const value = (await this.readline.question(`Choose [${fallback}]: `)).trim() || fallback;
      const choice = Number(value);

      if (Number.isInteger(choice) && choice >= 1 && choice <= options.length) {
        return choice - 1;
      }

      this.log("Enter a valid option number.");
    }
  }

  log(line: string) {
    console.log(line);
  }

  close() {
    this.readline.close();
  }
}

function parseNumberInput(rawValue: string, fieldName: string) {
  const value = Number(rawValue);

  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`${fieldName} must be a positive integer.`);
  }

  return value;
}

function formatCheck(check: DoctorCheck) {
  return `${check.ok ? "OK" : "FAIL"}  ${check.name}: ${check.detail}`;
}

function boardRepos(snapshot: ProjectSnapshot): RepoTarget[] {
  const seen = new Set<string>();
  const repos: RepoTarget[] = [];

  for (const item of snapshot.items) {
    if (!item.issue) {
      continue;
    }

    const key = repoKey(item.issue.owner, item.issue.repo);
    if (seen.has(key)) {
      continue;
    }

    seen.add(key);
    repos.push({ owner: item.issue.owner, repo: item.issue.repo });
  }

  return repos.sort((left, right) => repoKey(left.owner, left.repo).localeCompare(repoKey(right.owner, right.repo)));
}

function parseAllowedUsers(rawValue: string, defaultOwner: string) {
  const users = rawValue
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);

  return users.length ? users : [defaultOwner];
}

function defaultBaseDirectory(existingConfig: GlideFileConfig | undefined, cwd = process.cwd()) {
  const existingPath = existingConfig?.repos[0]?.localPath;
  return existingPath ? path.dirname(existingPath) : path.resolve(cwd, "..");
}

async function selectRepoPath(
  prompter: SetupPrompter,
  git: GitPort,
  baseDirectory: string,
  repo: RepoTarget,
  existingPath?: string
) {
  const discovered = await git.findRepoCandidates(baseDirectory, repo);
  const candidates = Array.from(new Set([existingPath, ...discovered].filter(Boolean) as string[]));

  if (candidates.length === 1) {
    prompter.log(`OK  Repo mapping ${repoKey(repo.owner, repo.repo)}: ${candidates[0]}`);
    return candidates[0];
  }

  if (candidates.length > 1) {
    const choice = await prompter.choose(`Multiple local checkouts found for ${repoKey(repo.owner, repo.repo)}.`, [
      ...candidates,
      "Skip this repo"
    ]);

    if (choice < candidates.length) {
      prompter.log(`OK  Repo mapping ${repoKey(repo.owner, repo.repo)}: ${candidates[choice]}`);
      return candidates[choice];
    }

    return undefined;
  }

  const cloneTarget = path.join(baseDirectory, repo.repo);
  const shouldClone = await prompter.confirm(
    `No local checkout found for ${repoKey(repo.owner, repo.repo)}. Clone it to ${cloneTarget}?`,
    true
  );

  if (shouldClone) {
    const clonedPath = await git.cloneRepo(baseDirectory, repo);
    prompter.log(`OK  Cloned ${repoKey(repo.owner, repo.repo)} to ${clonedPath}`);
    return clonedPath;
  }

  const manualPath = (await prompter.ask(
    `Enter an existing local path for ${repoKey(repo.owner, repo.repo)} or leave blank to skip`
  )).trim();

  if (!manualPath) {
    return undefined;
  }

  const resolvedPath = path.resolve(manualPath);
  if (await git.matchesRepoCheckout(resolvedPath, repo)) {
    prompter.log(`OK  Repo mapping ${repoKey(repo.owner, repo.repo)}: ${resolvedPath}`);
    return resolvedPath;
  }

  prompter.log(`FAIL  ${resolvedPath} is not a checkout of ${repoKey(repo.owner, repo.repo)}.`);
  return undefined;
}

export class SetupWizard {
  constructor(
    private readonly github: GitHubPort,
    private readonly git: GitPort,
    private readonly prompter: SetupPrompter,
    private readonly env: NodeJS.ProcessEnv = process.env,
    private readonly cwd = process.cwd()
  ) {}

  async run(): Promise<SetupResult> {
    const lines: string[] = [];
    const configPath = getConfigPath(this.env, this.cwd);
    const existingConfig = readConfigFile(configPath) ?? this.loadEnvDefaults();

    try {
      const ghChecks = await this.github.doctor();
      lines.push(...ghChecks.map(formatCheck));

      if (ghChecks.some((check) => !check.ok)) {
        lines.push("");
        lines.push("Run `gh auth refresh -s project` if the project scope is missing, then rerun `glide setup`.");
        return { ok: false, lines, configPath };
      }

      const defaultProjectOwner = existingConfig?.projectOwner ?? "";
      const defaultProjectNumber = existingConfig?.projectNumber
        ? String(existingConfig.projectNumber)
        : "1";
      const projectOwner = await this.prompter.ask("GitHub project owner", defaultProjectOwner);
      const projectNumber = parseNumberInput(
        await this.prompter.ask("GitHub project number", defaultProjectNumber),
        "Project number"
      );

      const snapshot = await this.github.fetchProjectSnapshot({
        projectOwner,
        projectNumber,
        repos: []
      });
      const reposOnBoard = boardRepos(snapshot);
      const statuses = Object.keys(snapshot.statusOptionIds).sort();
      const missingStatuses = REQUIRED_STATUSES.filter(
        (status) => !statuses.some((option) => statusMatches(option, status))
      );

      lines.push(`OK  Project access: loaded ${projectOwner}#${projectNumber} with ${snapshot.items.length} issue item(s).`);
      lines.push(`INFO  Project statuses: ${statuses.join(", ") || "(none found)"}`);
      if (!statuses.some((option) => statusMatches(option, "Blocked"))) {
        lines.push("INFO  Optional status missing: Blocked");
      }
      lines.push(
        `INFO  Board repos: ${reposOnBoard.map((repo) => repoKey(repo.owner, repo.repo)).join(", ") || "(no issue items found)"}`
      );

      this.prompter.log("");
      this.prompter.log(`Project ${projectOwner}#${projectNumber} includes ${reposOnBoard.length} repo(s).`);
      this.prompter.log(`Repos on board: ${reposOnBoard.map((repo) => repoKey(repo.owner, repo.repo)).join(", ") || "(none)"}`);

      const baseDirectory = path.resolve(
        await this.prompter.ask("Base directory to scan or clone repos into", defaultBaseDirectory(existingConfig, this.cwd))
      );

      const repoMappings: RepoMapping[] = [];
      for (const repo of reposOnBoard) {
        const existingPath = existingConfig?.repos.find(
          (candidate) => candidate.owner === repo.owner && candidate.repo === repo.repo
        )?.localPath;
        const selectedPath = await selectRepoPath(this.prompter, this.git, baseDirectory, repo, existingPath);

        if (selectedPath) {
          repoMappings.push({
            owner: repo.owner,
            repo: repo.repo,
            localPath: path.resolve(selectedPath)
          });
        } else {
          lines.push(`FAIL  Repo mapping ${repoKey(repo.owner, repo.repo)}: no local checkout configured.`);
        }
      }

      const defaultAllowedUsers =
        existingConfig?.allowedUsers?.join(", ") ?? existingConfig?.projectOwner ?? projectOwner;
      const allowedUsers = parseAllowedUsers(
        await this.prompter.ask("Allowed GitHub usernames (comma-separated)", defaultAllowedUsers),
        projectOwner
      );

      const config: GlideFileConfig = {
        projectOwner,
        projectNumber,
        repos: repoMappings,
        ...(allowedUsers.length === 1 && allowedUsers[0] === projectOwner ? {} : { allowedUsers })
      };

      writeConfigFile(configPath, config);
      lines.push(`OK  Config file: wrote ${configPath}`);

      const gitChecks = await this.git.doctor(repoMappings);
      lines.push(...gitChecks.map(formatCheck));

      if (missingStatuses.length) {
        lines.push(`FAIL  Missing status options: ${missingStatuses.join(", ")}`);
      }

      if (repoMappings.length !== reposOnBoard.length) {
        const configured = new Set(repoMappings.map((repo) => repoKey(repo.owner, repo.repo)));
        const skipped = reposOnBoard
          .map((repo) => repoKey(repo.owner, repo.repo))
          .filter((repo) => !configured.has(repo));
        if (skipped.length) {
          lines.push(`FAIL  Unmapped repos: ${skipped.join(", ")}`);
        }
      }

      lines.push("");
      lines.push("Next steps:");
      lines.push("1. Run `glide doctor` to validate the full runtime configuration.");
      lines.push("2. Run `glide sync` for one polling pass.");
      lines.push("3. Run `glide daemon` to keep polling in the background.");

      const ok =
        !missingStatuses.length &&
        repoMappings.length === reposOnBoard.length &&
        gitChecks.every((check) => check.ok);

      return { ok, lines, configPath, config };
    } finally {
      await this.prompter.close();
    }
  }

  private loadEnvDefaults() {
    try {
      return parseProjectConfigFromEnv(this.env);
    } catch {
      return undefined;
    }
  }
}
