import test from "node:test";
import assert from "node:assert/strict";

import { parseWorkflowMarkdown, workflowNumber } from "./workflow.js";

test("parseWorkflowMarkdown parses front matter keys and prompt template", () => {
  const workflow = parseWorkflowMarkdown(`---
orchestrator.poll_interval_seconds: 45
orchestrator.max_concurrency: 3
tracker.active_states: [Ready, In Progress]
---
You are the coding agent.
Follow policy in this workflow.
`);

  assert.equal(workflow.config["orchestrator.poll_interval_seconds"], 45);
  assert.equal(workflow.config["orchestrator.max_concurrency"], 3);
  assert.deepEqual(workflow.config["tracker.active_states"], ["Ready", "In Progress"]);
  assert.match(workflow.promptTemplate, /You are the coding agent\./);
});

test("workflowNumber returns fallback when key is missing", () => {
  const workflow = parseWorkflowMarkdown(`---
orchestrator.poll_interval_seconds: 60
---
Prompt
`);
  assert.equal(workflowNumber(workflow, "missing.value", 12), 12);
});

test("parseWorkflowMarkdown rejects missing front matter", () => {
  assert.throws(() => parseWorkflowMarkdown("No front matter"), /must start with YAML front matter/);
});
