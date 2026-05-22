import type { CodexPort, DoctorCheck, NormalizedIssue, RunnerOptions } from "./types.js";
import { hasCommand, runCommand } from "./util.js";

function buildCommonArgs(
  repoPath: string,
  model?: string,
  profile?: string,
  reasoningEffort?: string,
  enableSearch?: boolean
) {
  const args = ["exec", "-C", repoPath, "-s", "workspace-write"];

  if (profile) {
    args.push("-p", profile);
  }

  if (model) {
    args.push("-m", model);
  }

  if (reasoningEffort) {
    args.push("-c", `model_reasoning_effort="${reasoningEffort}"`);
  }

  void enableSearch;

  return args;
}

export class CodexClient implements CodexPort {
  constructor(
    private readonly model?: string,
    private readonly profile?: string,
    private readonly reasoningEffort?: string,
    private readonly enableSearch = false,
    private readonly workflowPromptTemplate?: string
  ) {}

  private createSessionId(kind: "plan" | "implement", issueIdentifier: string) {
    return `${kind}:${issueIdentifier}:${Date.now().toString(36)}`;
  }

  private renderWorkflowContext(
    issue: NormalizedIssue,
    mode: "plan" | "implement",
    planBody?: string,
    feedback?: string[]
  ) {
    const template = this.workflowPromptTemplate;
    if (!template) {
      return "";
    }

    const rendered = template
      .replaceAll("{{mode}}", mode)
      .replaceAll("{{issue.identifier}}", issue.identifier)
      .replaceAll("{{issue.title}}", issue.title)
      .replaceAll("{{issue.url}}", issue.url ?? "")
      .replaceAll("{{issue.body}}", issue.description || "(empty)")
      .replaceAll("{{plan}}", planBody ?? "")
      .replaceAll("{{feedback}}", (feedback ?? []).join("\n"));

    return `\nWorkflow policy:\n${rendered}\n`;
  }

  async doctor(): Promise<DoctorCheck[]> {
    const exists = await hasCommand("codex");

    return [
      {
        name: "Codex CLI",
        ok: exists,
        detail: exists ? "Found codex in PATH." : "codex is not installed."
      }
    ];
  }

  async generatePlan(issue: NormalizedIssue, repoPath: string, options: RunnerOptions = {}): Promise<string> {
    const sessionId = this.createSessionId("plan", issue.identifier);
    options.onEvent?.({ type: "start", sessionId, message: "Runner session started (plan)" });
    const workflowContext = this.renderWorkflowContext(issue, "plan");
    const prompt = `
You are drafting a GitHub issue plan before coding starts.

Issue: ${issue.identifier}
Title: ${issue.title}
URL: ${issue.url ?? "(none)"}

Issue body:
${issue.description || "(empty)"}
${workflowContext}

Return markdown with exactly these sections:
## Summary
## Implementation Steps
## Assumptions
## Risks
## Proposed Tests

Keep it concise and implementation-oriented.
`.trim();

    try {
      const { stdout } = await runCommand(
        "codex",
        [...buildCommonArgs(repoPath, this.model, this.profile, this.reasoningEffort, this.enableSearch), prompt],
        { signal: options.signal }
      );

      const trimmed = stdout.trim();
      options.onEvent?.({ type: "stdout", sessionId, output: trimmed });
      options.onEvent?.({ type: "complete", sessionId, message: "Runner session completed (plan)" });
      return trimmed;
    } catch (error) {
      const abortError = error instanceof Error && (error.name === "AbortError" || (error as { code?: string }).code === "ABORT_ERR");
      if (abortError) {
        options.onEvent?.({ type: "cancelled", sessionId, message: "Runner session cancelled (plan)" });
      } else {
        options.onEvent?.({
          type: "error",
          sessionId,
          message: error instanceof Error ? error.message : "unknown runner error"
        });
      }
      throw error;
    }
  }

  async implement(
    issue: NormalizedIssue,
    repoPath: string,
    planBody: string,
    feedback: string[] = [],
    options: RunnerOptions = {}
  ): Promise<string> {
    const sessionId = this.createSessionId("implement", issue.identifier);
    options.onEvent?.({ type: "start", sessionId, message: "Runner session started (implement)" });
    const feedbackBlock = feedback.length
      ? `\nRecent review or issue feedback to address:\n${feedback.map((item) => `- ${item}`).join("\n")}\n`
      : "";

    const workflowContext = this.renderWorkflowContext(issue, "implement", planBody, feedback);
    const prompt = `
Implement the approved GitHub issue in this repository.

Issue: ${issue.identifier}
Title: ${issue.title}
URL: ${issue.url ?? "(none)"}

Approved plan:
${planBody}
${feedbackBlock}
${workflowContext}

Requirements:
- make the code changes directly in this repo
- run relevant tests or checks when possible
- keep the response concise

Return markdown with exactly these sections:
## Summary
## Checks
## Risks
`.trim();

    try {
      const { stdout } = await runCommand(
        "codex",
        [...buildCommonArgs(repoPath, this.model, this.profile, this.reasoningEffort, this.enableSearch), prompt],
        { signal: options.signal }
      );

      const trimmed = stdout.trim();
      options.onEvent?.({ type: "stdout", sessionId, output: trimmed });
      options.onEvent?.({ type: "complete", sessionId, message: "Runner session completed (implement)" });
      return trimmed;
    } catch (error) {
      const abortError = error instanceof Error && (error.name === "AbortError" || (error as { code?: string }).code === "ABORT_ERR");
      if (abortError) {
        options.onEvent?.({ type: "cancelled", sessionId, message: "Runner session cancelled (implement)" });
      } else {
        options.onEvent?.({
          type: "error",
          sessionId,
          message: error instanceof Error ? error.message : "unknown runner error"
        });
      }
      throw error;
    }
  }
}
