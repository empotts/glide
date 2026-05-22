import fs from "node:fs/promises";
import path from "node:path";

import type { NormalizedIssue, RunRecord, RuntimeState } from "./types.js";

function defaultNormalizedIssue(run: Partial<RunRecord>): NormalizedIssue {
  const issue = run.issue;
  const identifier =
    issue && typeof issue.owner === "string" && typeof issue.repo === "string" && typeof issue.number === "number"
      ? `${issue.owner}/${issue.repo}#${issue.number}`
      : run.issueKey ?? "unknown#0";

  return {
    id: identifier,
    identifier,
    title: issue?.title ?? "(unknown issue)",
    description: issue?.body ?? null,
    priority: null,
    state: "unknown",
    branch_name: run.branchName ?? null,
    url: issue?.url ?? null,
    labels: []
  };
}

const emptyState: RuntimeState = {
  version: 1,
  projectItems: {},
  runs: {},
  pendingCodingQueue: [],
  activeCodingIssueKeys: [],
  retryQueue: []
};

export class StateStore {
  constructor(private readonly statePath: string) {}

  async load(): Promise<RuntimeState> {
    try {
      const raw = await fs.readFile(this.statePath, "utf8");
      const parsed = JSON.parse(raw) as Partial<RuntimeState> & {
        approvedQueue?: string[];
        activeCodingIssueKey?: string;
      };
      const runs = Object.fromEntries(
        Object.entries(parsed.runs ?? {}).map(([key, run]) => {
          const candidate = run as RunRecord;
          return [
            key,
            {
              ...candidate,
              issueKey: candidate.issueKey ?? key,
              normalizedIssue: candidate.normalizedIssue ?? defaultNormalizedIssue(candidate)
            } satisfies RunRecord
          ];
        })
      );

      return {
        version: parsed.version ?? 1,
        projectItems: parsed.projectItems ?? {},
        runs,
        pendingCodingQueue: parsed.pendingCodingQueue ?? parsed.approvedQueue ?? [],
        activeCodingIssueKeys: parsed.activeCodingIssueKeys ?? (parsed.activeCodingIssueKey ? [parsed.activeCodingIssueKey] : []),
        retryQueue: parsed.retryQueue ?? []
      };
    } catch {
      return structuredClone(emptyState);
    }
  }

  async save(state: RuntimeState) {
    await fs.mkdir(path.dirname(this.statePath), { recursive: true });
    await fs.writeFile(this.statePath, JSON.stringify(state, null, 2));
  }
}
