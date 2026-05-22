import fs from "node:fs";
import path from "node:path";

type Scalar = string | number | boolean;
type WorkflowTree = Record<string, Scalar | Scalar[]>;

export interface WorkflowDocument {
  path: string;
  config: WorkflowTree;
  promptTemplate: string;
}

function coerceScalar(value: string): Scalar {
  const trimmed = value.trim();
  if (trimmed === "true") return true;
  if (trimmed === "false") return false;
  if (/^-?\d+(\.\d+)?$/.test(trimmed)) return Number(trimmed);
  return trimmed.replace(/^['"]|['"]$/g, "");
}

function parseInlineList(value: string): Scalar[] {
  return value
    .trim()
    .replace(/^\[/, "")
    .replace(/\]$/, "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean)
    .map(coerceScalar);
}

function parseFrontMatter(source: string): WorkflowTree {
  const lines = source.split(/\r?\n/);
  const config: WorkflowTree = {};

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) {
      continue;
    }

    const separator = line.indexOf(":");
    if (separator <= 0) {
      continue;
    }

    const key = line.slice(0, separator).trim();
    const value = line.slice(separator + 1).trim();
    if (!key) {
      continue;
    }

    if (value.startsWith("[") && value.endsWith("]")) {
      config[key] = parseInlineList(value);
      continue;
    }

    config[key] = coerceScalar(value);
  }

  return config;
}

export function parseWorkflowMarkdown(markdown: string, workflowPath = "WORKFLOW.md"): WorkflowDocument {
  const frontMatterMatch = markdown.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!frontMatterMatch) {
    throw new Error(`${workflowPath} must start with YAML front matter bounded by --- lines.`);
  }

  const [, frontMatter, promptTemplate] = frontMatterMatch;
  const config = parseFrontMatter(frontMatter);
  const normalizedPrompt = promptTemplate.trim();
  if (!normalizedPrompt) {
    throw new Error(`${workflowPath} must include a non-empty prompt body after front matter.`);
  }

  return {
    path: workflowPath,
    config,
    promptTemplate: normalizedPrompt
  };
}

export function readWorkflowMarkdown(workflowPath: string): WorkflowDocument {
  const absolutePath = path.resolve(workflowPath);
  if (!fs.existsSync(absolutePath)) {
    throw new Error(`Workflow file not found: ${absolutePath}`);
  }

  const raw = fs.readFileSync(absolutePath, "utf8");
  return parseWorkflowMarkdown(raw, absolutePath);
}

export function workflowNumber(
  workflow: WorkflowDocument | undefined,
  key: string,
  fallback: number
): number {
  const candidate = workflow?.config[key];
  return typeof candidate === "number" && Number.isFinite(candidate) ? candidate : fallback;
}
