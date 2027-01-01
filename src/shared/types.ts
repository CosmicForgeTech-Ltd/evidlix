export const SCHEMA_VERSION = 1;

export interface RunLimits {
  maxIssues: number;
  maxFiles: number;
  maxFileBytes: number;
  maxTotalBytes: number;
  partBytes: number;
}

export type PlanState = 'active' | 'evaluation' | 'expired' | 'unlicensed' | 'development';

export interface Entitlement {
  state: PlanState;
  /** True when the full limits apply. */
  full: boolean;
  limits: RunLimits;
  trialEndDate: string | null;
  subscriptionEndDate: string | null;
}

/** Site-wide rules set by a Jira administrator. */
export interface SitePolicy {
  schemaVersion: number;
  version: number;
  /** Whether users may approve restricted comments, files and issues at all. */
  allowRestricted: boolean;
  blockedFieldIds: string[];
  maxIssues: number;
  maxFileBytes: number;
  historyRetentionDays: number;
  updatedAt: string | null;
}

export type ScopeType = 'filter' | 'jql' | 'keys';

export type SavedScope =
  { type: 'filter'; filterId: string; filterName: string } | { type: 'jql'; jql: string };

export interface ContentSelection {
  /** Jira field IDs. Nothing is exported unless it is listed here. */
  fields: string[];
  includeComments: boolean;
  includeAttachments: boolean;
  /** Lower-case extensions without dots; empty means every type. */
  attachmentExtensions: string[];
  maxFileBytes: number;
}

/** Explicit per-run approvals. Deliberately not part of a preset. */
export interface RestrictedApproval {
  comments: boolean;
  attachments: boolean;
  issues: boolean;
}

export interface Preset {
  schemaVersion: number;
  id: string;
  name: string;
  scope: SavedScope | null;
  content: ContentSelection;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface PresetInput {
  id?: string;
  /** Version the edit is based on; required when updating. */
  version?: number;
  name: string;
  scope: SavedScope | null;
  content: ContentSelection;
}

export const RUN_STATES = [
  'QUEUED',
  'RUNNING',
  'COMPLETE',
  'PARTIAL',
  'FAILED',
  'CANCELLED',
] as const;
export type RunState = (typeof RUN_STATES)[number];

export interface RunCounts {
  issuesRequested: number;
  issuesIncluded: number;
  commentsIncluded: number;
  filesIncluded: number;
  bytes: number;
  omitted: number;
  failed: number;
}

/** Metadata only: no issue keys, queries, file names or content. */
export interface RunRecord {
  schemaVersion: number;
  runId: string;
  title: string;
  scopeType: ScopeType;
  plan: PlanState;
  state: RunState;
  startedAt: string;
  updatedAt: string;
  counts: RunCounts;
  parts: number;
  manifestSha256: string | null;
  restrictedApproved: boolean;
}

export interface StartRunInput {
  title: string;
  scopeType: ScopeType;
  content: ContentSelection;
  restricted: RestrictedApproval;
}

export interface StartRunOutput {
  runId: string;
  startedAt: string;
  limits: RunLimits;
  entitlement: Entitlement;
}

export interface RunSummaryInput {
  runId: string;
  state: Exclude<RunState, 'QUEUED' | 'RUNNING'>;
  counts: RunCounts;
  parts: number;
  manifestSha256: string | null;
}

export interface Bootstrap {
  entitlement: Entitlement;
  policy: SitePolicy;
  appVersion: string;
}

export interface PurgeResult {
  deleted: number;
  /** False when another call is needed to finish. */
  done: boolean;
}

/** Resolver contract shared by the UI and the backend. */
export interface Api {
  getBootstrap: { in: undefined; out: Bootstrap };
  getEntitlement: { in: undefined; out: Entitlement };
  listPresets: { in: undefined; out: Preset[] };
  savePreset: { in: PresetInput; out: Preset };
  deletePreset: { in: { id: string }; out: { deleted: true } };
  startRun: { in: StartRunInput; out: StartRunOutput };
  recordRunSummary: { in: RunSummaryInput; out: RunRecord };
  listRuns: { in: undefined; out: RunRecord[] };
  deleteMyData: { in: undefined; out: PurgeResult };
  savePolicy: { in: Omit<SitePolicy, 'schemaVersion' | 'updatedAt'>; out: SitePolicy };
  purgeSiteData: { in: { confirm: string }; out: PurgeResult };
}
export type ApiName = keyof Api;
