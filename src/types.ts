export type RunPhase =
  | "idle"
  | "planning"
  | "planned"
  | "coding"
  | "review_ready"
  | "paused"
  | "failed";

export interface RepoMapping {
  owner: string;
  repo: string;
  localPath: string;
}

export interface RepoTarget {
  owner: string;
  repo: string;
}

export interface WatchedProjectConfig {
  projectOwner: string;
  projectNumber: number;
  repos: RepoMapping[];
}

export interface GlideFileConfig {
  projectOwner: string;
  projectNumber: number;
  repos: RepoMapping[];
  allowedUsers?: string[];
  runtime?: {
    workflowPath?: string;
    pollIntervalSeconds?: number;
    statePath?: string;
    reposRoot?: string;
    worktreesRoot?: string;
    maxConcurrency?: number;
    retryBaseDelaySeconds?: number;
    retryMaxDelaySeconds?: number;
    retryMaxAttempts?: number;
    statusPolicy?: Partial<GlideStatusPolicy>;
    commandPolicy?: Partial<GlideCommandPolicy>;
    codexModel?: string;
    codexProfile?: string;
    codexReasoningEffort?: string;
    codexSearch?: boolean;
  };
}

export interface GlideStatusPolicy {
  ready: string;
  inProgress: string;
  inReview: string;
  done: string;
  blocked: string;
}

export interface GlideCommandPolicy {
  close: string;
  revise: string;
  pause: string;
  resume: string;
  retry: string;
}

export interface GlideConfig {
  configPath: string;
  workflowPath: string;
  project: WatchedProjectConfig;
  pollIntervalSeconds: number;
  maxConcurrency: number;
  statePath: string;
  reposRoot: string;
  worktreesRoot: string;
  retryBaseDelaySeconds: number;
  retryMaxDelaySeconds: number;
  retryMaxAttempts: number;
  workflowPromptTemplate?: string;
  statusPolicy: GlideStatusPolicy;
  commandPolicy: GlideCommandPolicy;
  allowedUsers: string[];
  codexModel?: string;
  codexProfile?: string;
  codexReasoningEffort?: string;
  codexSearch: boolean;
}

export interface IssueRef {
  owner: string;
  repo: string;
  number: number;
  title: string;
  body: string;
  url: string;
  author?: string;
}

export interface NormalizedIssue {
  id: string;
  identifier: string;
  title: string;
  description: string | null;
  priority: number | null;
  state: string;
  branch_name: string | null;
  url: string | null;
  labels: string[];
}

export interface ProjectItemSnapshot {
  projectItemId: string;
  projectId: string;
  statusFieldId: string;
  statusOptionIds: Record<string, string>;
  status: string;
  normalizedIssue?: NormalizedIssue | null;
  issue: IssueRef | null;
}

export interface ProjectSnapshot {
  projectId: string;
  projectOwner: string;
  projectNumber: number;
  statusFieldId: string;
  statusOptionIds: Record<string, string>;
  items: ProjectItemSnapshot[];
}

export interface IssueComment {
  id: number;
  author: string;
  body: string;
  createdAt: string;
}

export interface ReviewComment {
  id: number;
  author: string;
  body: string;
  createdAt: string;
}

export interface PullRequestRef {
  number: number;
  url: string;
  title: string;
  isDraft: boolean;
}

export type PullRequestState = "open" | "closed" | "merged";

export interface WorktreeInfo {
  branchName: string;
  worktreePath: string;
  baseBranch: string;
}

export interface RunRecord {
  issueKey: string;
  issue: IssueRef;
  normalizedIssue: NormalizedIssue;
  projectItemId: string;
  projectId: string;
  statusFieldId: string;
  statusOptionIds: Record<string, string>;
  phase: RunPhase;
  planBody?: string;
  planCommentId?: number;
  latestSummary?: string;
  needsReplanOnReady?: boolean;
  branchName?: string;
  worktreePath?: string;
  baseBranch?: string;
  pullRequest?: PullRequestRef;
  lastProcessedIssueCommentId: number;
  lastProcessedPrCommentId: number;
  lastProcessedReviewCommentId: number;
  failureStage?: "planning" | "coding";
  retryAttempt?: number;
  retryDueAt?: string;
  stopRequested?: boolean;
  stopReason?: string;
  updatedAt: string;
}

export interface RetryEntry {
  issueKey: string;
  dueAt: string;
  attempt: number;
}

export interface ProjectItemMemory {
  projectItemId: string;
  lastStatus: string;
  lastSeenAt: string;
  issueKey?: string;
}

export interface RuntimeState {
  version: number;
  projectItems: Record<string, ProjectItemMemory>;
  runs: Record<string, RunRecord>;
  pendingCodingQueue: string[];
  activeCodingIssueKeys?: string[];
  retryQueue?: RetryEntry[];
}

export interface DoctorCheck {
  name: string;
  ok: boolean;
  detail: string;
}

export interface SyncSummary {
  watchedProjects: number;
  runsCreated: number;
  codingQueued: number;
  codingRunsCompleted: number;
  failures: string[];
}

export interface OrchestratorEvent {
  event: string;
  issueKey?: string;
  phase?: RunPhase;
  message: string;
  [key: string]: unknown;
}

export type OrchestratorEventSink = (event: OrchestratorEvent) => void;

export interface RunnerEvent {
  type: "start" | "stdout" | "complete" | "cancelled" | "error";
  sessionId: string;
  message?: string;
  output?: string;
}

export interface RunnerOptions {
  signal?: AbortSignal;
  onEvent?: (event: RunnerEvent) => void;
}

export interface GitHubPort {
  doctor(): Promise<DoctorCheck[]>;
  fetchProjectSnapshot(project: WatchedProjectConfig): Promise<ProjectSnapshot>;
  listIssueComments(issue: IssueRef): Promise<IssueComment[]>;
  listPullRequestComments(pr: PullRequestRef, issue: IssueRef): Promise<IssueComment[]>;
  listReviewComments(pr: PullRequestRef, issue: IssueRef): Promise<ReviewComment[]>;
  getPullRequestState(pr: PullRequestRef, issue: IssueRef): Promise<PullRequestState>;
  postIssueComment(issue: IssueRef, body: string): Promise<number>;
  updateIssueComment(issue: IssueRef, commentId: number, body: string): Promise<void>;
  closePullRequest(pr: PullRequestRef, issue: IssueRef): Promise<void>;
  createOrFindDraftPr(
    issue: IssueRef,
    branchName: string,
    baseBranch: string,
    body: string
  ): Promise<PullRequestRef>;
  postPullRequestComment(pr: PullRequestRef, issue: IssueRef, body: string): Promise<number>;
  updateProjectStatus(item: ProjectItemSnapshot | RunRecord, status: string): Promise<void>;
}

export interface CodexPort {
  doctor(): Promise<DoctorCheck[]>;
  generatePlan(issue: NormalizedIssue, repoPath: string, options?: RunnerOptions): Promise<string>;
  implement(
    issue: NormalizedIssue,
    repoPath: string,
    planBody: string,
    feedback?: string[],
    options?: RunnerOptions
  ): Promise<string>;
}

export interface GitPort {
  doctor(repos: RepoMapping[]): Promise<DoctorCheck[]>;
  matchesRepoCheckout(repoPath: string, repo: RepoTarget): Promise<boolean>;
  findRepoCandidates(baseDirectory: string, repo: RepoTarget): Promise<string[]>;
  cloneRepo(baseDirectory: string, repo: RepoTarget): Promise<string>;
  cleanupManagedWorktrees(repoPath: string, managedWorktreesRoot: string): Promise<string[]>;
  prepareWorktree(repo: RepoMapping, issue: IssueRef): Promise<WorktreeInfo>;
  commitAndPush(repo: RepoMapping, issue: IssueRef, worktree: WorktreeInfo): Promise<boolean>;
}
