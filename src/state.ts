import fs from "node:fs/promises";
import path from "node:path";

import type { RuntimeState } from "./types.js";

const emptyState: RuntimeState = {
  version: 1,
  projectItems: {},
  runs: {},
  pendingCodingQueue: []
};

export class StateStore {
  constructor(private readonly statePath: string) {}

  async load(): Promise<RuntimeState> {
    try {
      const raw = await fs.readFile(this.statePath, "utf8");
      const parsed = JSON.parse(raw) as Partial<RuntimeState> & { approvedQueue?: string[] };

      return {
        version: parsed.version ?? 1,
        projectItems: parsed.projectItems ?? {},
        runs: parsed.runs ?? {},
        pendingCodingQueue: parsed.pendingCodingQueue ?? parsed.approvedQueue ?? [],
        activeCodingIssueKey: parsed.activeCodingIssueKey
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
