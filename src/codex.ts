import type { CodexPort, DoctorCheck, IssueRef } from "./types.js";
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
    private readonly enableSearch = false
  ) {}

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

  async generatePlan(issue: IssueRef, repoPath: string): Promise<string> {
    const prompt = `
You are drafting a GitHub issue plan before coding starts.

Issue: ${issue.owner}/${issue.repo}#${issue.number}
Title: ${issue.title}
URL: ${issue.url}

Issue body:
${issue.body || "(empty)"}

Return markdown with exactly these sections:
## Summary
## Implementation Steps
## Assumptions
## Risks
## Proposed Tests

Keep it concise and implementation-oriented.
`.trim();

    const { stdout } = await runCommand("codex", [
      ...buildCommonArgs(repoPath, this.model, this.profile, this.reasoningEffort, this.enableSearch),
      prompt
    ]);

    return stdout.trim();
  }

  async implement(issue: IssueRef, repoPath: string, planBody: string, feedback: string[] = []): Promise<string> {
    const feedbackBlock = feedback.length
      ? `\nRecent review or issue feedback to address:\n${feedback.map((item) => `- ${item}`).join("\n")}\n`
      : "";

    const prompt = `
Implement the approved GitHub issue in this repository.

Issue: ${issue.owner}/${issue.repo}#${issue.number}
Title: ${issue.title}
URL: ${issue.url}

Approved plan:
${planBody}
${feedbackBlock}

Requirements:
- make the code changes directly in this repo
- run relevant tests or checks when possible
- keep the response concise

Return markdown with exactly these sections:
## Summary
## Checks
## Risks
`.trim();

    const { stdout } = await runCommand("codex", [
      ...buildCommonArgs(repoPath, this.model, this.profile, this.reasoningEffort, this.enableSearch),
      prompt
    ]);

    return stdout.trim();
  }
}
