import type {
  DoctorCheck,
  GitHubPort,
  IssueComment,
  IssueRef,
  ProjectItemSnapshot,
  ProjectSnapshot,
  PullRequestRef,
  PullRequestState,
  ReviewComment,
  RunRecord,
  WatchedProjectConfig
} from "./types.js";
import { hasCommand, normalizeStatus, runCommand } from "./util.js";

type GraphQlProjectResponse = {
  data?: {
    user?: {
      projectV2?: {
        id: string;
        fields: {
          nodes: Array<{
            id?: string;
            name?: string;
            options?: Array<{ id: string; name: string }>;
          }>;
        };
        items: {
          nodes: Array<{
            id: string;
            content: null | {
              __typename: string;
              number?: number;
              title?: string;
              body?: string;
              url?: string;
              labels?: { nodes?: Array<{ name?: string }> };
              author?: { login?: string };
              repository?: { name?: string; owner?: { login?: string } };
            };
            fieldValues: {
              nodes: Array<{
                name?: string;
                field?: { name?: string };
              }>;
            };
          }>;
        };
      };
    };
  };
};

type ProjectFieldNode = NonNullable<
  NonNullable<NonNullable<NonNullable<GraphQlProjectResponse["data"]>["user"]>["projectV2"]>["fields"]
>["nodes"][number];

function normalizeStatusOptionIds(fields: ProjectFieldNode[]) {
  const statusField = fields.find((field) => field.name === "Status");

  if (!statusField?.id || !statusField.options) {
    throw new Error("Project is missing a single-select Status field.");
  }

  const optionIds: Record<string, string> = {};
  for (const option of statusField.options) {
    optionIds[option.name] = option.id;
  }

  return {
    statusFieldId: statusField.id,
    statusOptionIds: optionIds
  };
}

function parsePriorityValue(value: string | undefined): number | null {
  if (!value) return null;
  const normalized = value.trim().toLowerCase();
  if (!normalized) return null;
  if (normalized.includes("p0")) return 0;
  if (normalized.includes("p1")) return 1;
  if (normalized.includes("p2")) return 2;
  if (normalized.includes("p3")) return 3;
  if (normalized.includes("critical")) return 0;
  if (normalized.includes("high")) return 1;
  if (normalized.includes("medium")) return 2;
  if (normalized.includes("low")) return 3;
  return null;
}

function projectPriority(fieldValues: Array<{ name?: string; field?: { name?: string } }>): number | null {
  const priorityNode = fieldValues.find((value) => (value.field?.name ?? "").trim().toLowerCase() === "priority");
  return parsePriorityValue(priorityNode?.name);
}

function toNormalizedIssue(issue: IssueRef, status: string, labels: string[], priority: number | null) {
  return {
    id: `${issue.owner}/${issue.repo}#${issue.number}`,
    identifier: `${issue.owner}/${issue.repo}#${issue.number}`,
    title: issue.title,
    description: issue.body || null,
    priority,
    state: status,
    branch_name: null,
    url: issue.url,
    labels
  };
}

export class GhGitHubClient implements GitHubPort {
  async doctor(): Promise<DoctorCheck[]> {
    const checks: DoctorCheck[] = [];
    const ghExists = await hasCommand("gh");

    checks.push({
      name: "gh CLI",
      ok: ghExists,
      detail: ghExists ? "Found gh in PATH." : "gh is not installed."
    });

    if (!ghExists) {
      return checks;
    }

    try {
      const { stdout } = await runCommand("gh", ["auth", "status"]);
      const hasProjectScope = stdout.includes("'project'") || stdout.includes("'read:project'");
      checks.push({
        name: "GitHub auth",
        ok: stdout.includes("Logged in to github.com account"),
        detail: stdout.includes("Logged in to github.com account")
          ? "gh is authenticated."
          : "gh is not authenticated."
      });
      checks.push({
        name: "GitHub project scope",
        ok: hasProjectScope,
        detail: hasProjectScope
          ? "project scope detected."
          : "Missing project scope. Run `gh auth refresh -s project`."
      });
    } catch (error) {
      checks.push({
        name: "GitHub auth",
        ok: false,
        detail: error instanceof Error ? error.message : "Could not inspect gh auth status."
      });
    }

    return checks;
  }

  async fetchProjectSnapshot(project: WatchedProjectConfig): Promise<ProjectSnapshot> {
    const query = `
      query($login: String!, $number: Int!) {
        user(login: $login) {
          projectV2(number: $number) {
            id
            fields(first: 50) {
              nodes {
                ... on ProjectV2SingleSelectField {
                  id
                  name
                  options {
                    id
                    name
                  }
                }
              }
            }
            items(first: 100) {
              nodes {
                id
                content {
                  __typename
                  ... on Issue {
                    number
                    title
                    body
                    url
                    labels(first: 50) {
                      nodes {
                        name
                      }
                    }
                    author {
                      login
                    }
                    repository {
                      name
                      owner {
                        login
                      }
                    }
                  }
                }
                fieldValues(first: 20) {
                  nodes {
                    ... on ProjectV2ItemFieldSingleSelectValue {
                      name
                      field {
                        ... on ProjectV2SingleSelectField {
                          name
                        }
                      }
                    }
                  }
                }
              }
            }
          }
        }
      }
    `;

    const { stdout } = await runCommand("gh", [
      "api",
      "graphql",
      "-f",
      `query=${query}`,
      "-f",
      `login=${project.projectOwner}`,
      "-F",
      `number=${project.projectNumber}`
    ]);

    const parsed = JSON.parse(stdout) as GraphQlProjectResponse;
    const projectNode = parsed.data?.user?.projectV2;

    if (!projectNode) {
      throw new Error(
        `Could not load project ${project.projectOwner}#${project.projectNumber}. Check ownership and scopes.`
      );
    }

    const { statusFieldId, statusOptionIds } = normalizeStatusOptionIds(projectNode.fields.nodes);

    const items: ProjectItemSnapshot[] = projectNode.items.nodes
      .map((node) => {
        const status = node.fieldValues.nodes.find((value) => value.field?.name === "Status")?.name ?? "Todo";
        const content = node.content;

        if (
          !content ||
          content.__typename !== "Issue" ||
          typeof content.number !== "number" ||
          !content.title ||
          !content.url ||
          typeof content.repository?.owner?.login !== "string" ||
          typeof content.repository?.name !== "string"
        ) {
          return {
            projectItemId: node.id,
            projectId: projectNode.id,
            statusFieldId,
            statusOptionIds,
            status,
            normalizedIssue: null,
            issue: null
          };
        }

        const issue: IssueRef = {
          owner: content.repository.owner.login,
          repo: content.repository.name,
          number: content.number,
          title: content.title,
          body: content.body ?? "",
          url: content.url,
          author: content.author?.login
        };
        const labels = (content.labels?.nodes ?? [])
          .map((entry) => entry.name?.trim() ?? "")
          .filter(Boolean);
        const priority = projectPriority(node.fieldValues.nodes);

        return {
          projectItemId: node.id,
          projectId: projectNode.id,
          statusFieldId,
          statusOptionIds,
          status,
          normalizedIssue: toNormalizedIssue(issue, status, labels, priority),
          issue
        };
      })
      .filter((item) => item.issue !== null);

    return {
      projectId: projectNode.id,
      projectOwner: project.projectOwner,
      projectNumber: project.projectNumber,
      statusFieldId,
      statusOptionIds,
      items
    };
  }

  async listIssueComments(issue: IssueRef): Promise<IssueComment[]> {
    const { stdout } = await runCommand("gh", [
      "api",
      `repos/${issue.owner}/${issue.repo}/issues/${issue.number}/comments?per_page=100`
    ]);
    const parsed = JSON.parse(stdout) as Array<{
      id: number;
      body: string;
      created_at: string;
      user?: { login?: string };
    }>;

    return parsed.map((comment) => ({
      id: comment.id,
      author: comment.user?.login ?? "unknown",
      body: comment.body,
      createdAt: comment.created_at
    }));
  }

  async listPullRequestComments(pr: PullRequestRef, issue: IssueRef): Promise<IssueComment[]> {
    const { stdout } = await runCommand("gh", [
      "api",
      `repos/${issue.owner}/${issue.repo}/issues/${pr.number}/comments?per_page=100`
    ]);
    const parsed = JSON.parse(stdout) as Array<{
      id: number;
      body: string;
      created_at: string;
      user?: { login?: string };
    }>;

    return parsed.map((comment) => ({
      id: comment.id,
      author: comment.user?.login ?? "unknown",
      body: comment.body,
      createdAt: comment.created_at
    }));
  }

  async listReviewComments(pr: PullRequestRef, issue: IssueRef): Promise<ReviewComment[]> {
    const { stdout } = await runCommand("gh", [
      "api",
      `repos/${issue.owner}/${issue.repo}/pulls/${pr.number}/comments?per_page=100`
    ]);
    const parsed = JSON.parse(stdout) as Array<{
      id: number;
      body?: string;
      created_at: string;
      user?: { login?: string };
    }>;

    return parsed.map((comment) => ({
      id: comment.id,
      author: comment.user?.login ?? "unknown",
      body: comment.body ?? "",
      createdAt: comment.created_at
    }));
  }

  async getPullRequestState(pr: PullRequestRef, issue: IssueRef): Promise<PullRequestState> {
    const { stdout } = await runCommand("gh", ["api", `repos/${issue.owner}/${issue.repo}/pulls/${pr.number}`]);
    const parsed = JSON.parse(stdout) as { state?: string; merged_at?: string | null };

    if (parsed.merged_at) {
      return "merged";
    }

    return parsed.state === "open" ? "open" : "closed";
  }

  async postIssueComment(issue: IssueRef, body: string): Promise<number> {
    const { stdout } = await runCommand("gh", [
      "api",
      `repos/${issue.owner}/${issue.repo}/issues/${issue.number}/comments`,
      "-X",
      "POST",
      "-f",
      `body=${body}`
    ]);
    const parsed = JSON.parse(stdout) as { id: number };
    return parsed.id;
  }

  async updateIssueComment(issue: IssueRef, commentId: number, body: string): Promise<void> {
    await runCommand("gh", [
      "api",
      `repos/${issue.owner}/${issue.repo}/issues/comments/${commentId}`,
      "-X",
      "PATCH",
      "-f",
      `body=${body}`
    ]);
  }

  async closePullRequest(pr: PullRequestRef, issue: IssueRef): Promise<void> {
    await runCommand("gh", ["pr", "close", String(pr.number), "--repo", `${issue.owner}/${issue.repo}`]);
  }

  async createOrFindDraftPr(
    issue: IssueRef,
    branchName: string,
    baseBranch: string,
    body: string
  ): Promise<PullRequestRef> {
    const list = await runCommand("gh", [
      "pr",
      "list",
      "--repo",
      `${issue.owner}/${issue.repo}`,
      "--head",
      branchName,
      "--state",
      "all",
      "--json",
      "number,url,title,isDraft"
    ]);

    const existing = JSON.parse(list.stdout) as Array<{
      number: number;
      url: string;
      title: string;
      isDraft: boolean;
    }>;

    if (existing.length > 0) {
      return {
        number: existing[0].number,
        url: existing[0].url,
        title: existing[0].title,
        isDraft: existing[0].isDraft
      };
    }

    const title = issue.title;
    const created = await runCommand("gh", [
      "pr",
      "create",
      "--repo",
      `${issue.owner}/${issue.repo}`,
      "--head",
      branchName,
      "--base",
      baseBranch,
      "--title",
      title,
      "--body",
      body
    ]);

    const url = created.stdout.trim();

    return {
      number: Number(url.split("/").pop()),
      url,
      title,
      isDraft: false
    };
  }

  async postPullRequestComment(pr: PullRequestRef, issue: IssueRef, body: string): Promise<number> {
    const { stdout } = await runCommand("gh", [
      "api",
      `repos/${issue.owner}/${issue.repo}/issues/${pr.number}/comments`,
      "-X",
      "POST",
      "-f",
      `body=${body}`
    ]);
    const parsed = JSON.parse(stdout) as { id: number };
    return parsed.id;
  }

  async updateProjectStatus(item: ProjectItemSnapshot | RunRecord, status: string): Promise<void> {
    const optionEntry = Object.entries(item.statusOptionIds).find(
      ([name]) => normalizeStatus(name) === normalizeStatus(status)
    );
    const optionId = optionEntry?.[1];

    if (!optionId) {
      throw new Error(`Project status option ${status} does not exist.`);
    }

    const query = `
      mutation($project: ID!, $item: ID!, $field: ID!, $option: String!) {
        updateProjectV2ItemFieldValue(
          input: {
            projectId: $project
            itemId: $item
            fieldId: $field
            value: { singleSelectOptionId: $option }
          }
        ) {
          projectV2Item {
            id
          }
        }
      }
    `;

    await runCommand("gh", [
      "api",
      "graphql",
      "-f",
      `query=${query}`,
      "-f",
      `project=${item.projectId}`,
      "-f",
      `item=${item.projectItemId}`,
      "-f",
      `field=${item.statusFieldId}`,
      "-f",
      `option=${optionId}`
    ]);
  }
}
