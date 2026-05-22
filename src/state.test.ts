import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { StateStore } from "./state.js";

test("StateStore backfills normalizedIssue for legacy run records", async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "glide-state-"));
  const statePath = path.join(tempDir, "runtime.json");
  await fs.writeFile(
    statePath,
    JSON.stringify({
      version: 1,
      projectItems: {},
      runs: {
        "empotts/foo#12": {
          issueKey: "empotts/foo#12",
          issue: {
            owner: "empotts",
            repo: "foo",
            number: 12,
            title: "Legacy state",
            body: "missing normalizedIssue",
            url: "https://github.com/empotts/foo/issues/12"
          },
          projectItemId: "item-1",
          projectId: "project-1",
          statusFieldId: "status",
          statusOptionIds: {},
          phase: "planned",
          lastProcessedIssueCommentId: 0,
          lastProcessedPrCommentId: 0,
          lastProcessedReviewCommentId: 0,
          updatedAt: "2026-01-01T00:00:00.000Z"
        }
      },
      pendingCodingQueue: []
    })
  );

  const store = new StateStore(statePath);
  const loaded = await store.load();
  const run = loaded.runs["empotts/foo#12"];

  assert.equal(run.normalizedIssue.identifier, "empotts/foo#12");
  assert.equal(run.normalizedIssue.title, "Legacy state");
  assert.equal(run.normalizedIssue.branch_name, null);

  await fs.rm(tempDir, { recursive: true, force: true });
});
