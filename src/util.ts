import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export async function runCommand(
  command: string,
  args: string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv; signal?: AbortSignal } = {}
) {
  return execFileAsync(command, args, {
    cwd: options.cwd,
    env: {
      ...process.env,
      ...options.env,
      NO_COLOR: "1"
    },
    signal: options.signal,
    maxBuffer: 20 * 1024 * 1024
  });
}

export async function hasCommand(command: string) {
  try {
    await runCommand("which", [command]);
    return true;
  } catch {
    return false;
  }
}

export function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function nowIso() {
  return new Date().toISOString();
}

export function issueKey(owner: string, repo: string, number: number) {
  return `${owner}/${repo}#${number}`;
}

export function repoKey(owner: string, repo: string) {
  return `${owner}/${repo}`;
}

export function slugify(value: string) {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 36);
}

export interface CommandPolicy {
  close: string;
  revise: string;
  pause: string;
  resume: string;
  retry: string;
}

export function parseCommand(body: string, policy: CommandPolicy) {
  const lines = body
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  for (const line of lines) {
    if (line === policy.close) return { name: "close" as const };
    if (line === policy.pause) return { name: "pause" as const };
    if (line === policy.resume) return { name: "resume" as const };
    if (line === policy.retry) return { name: "retry" as const };
    if (line.startsWith(`${policy.revise} `)) {
      return {
        name: "revise" as const,
        argument: line.slice(`${policy.revise} `.length).trim()
      };
    }
  }

  return null;
}

export function normalizeStatus(status: string) {
  return status.trim().toLowerCase();
}

export function statusMatches(actual: string, expected: string) {
  return normalizeStatus(actual) === normalizeStatus(expected);
}
