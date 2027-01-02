export const SCHEMA_VERSION = 2;

export interface RunLimits {
  maxIssues: number;
  maxFiles: number;
  maxFileBytes: number;
  maxTotalBytes: number;
  /** Largest ZIP file, including pages and archive overhead. */
  partBytes: number;
  maxParts: number;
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

/**
 * Lifecycle of one handover. Work starts immediately in the browser, so there
 * is no separate queued state.
 */
export const RUN_STATES = [
  'RUNNING',
  'PAUSED',
  'COMPLETE',
  'PARTIAL',
  'FAILED',
  'CANCELLED',
  /** The browser session ended without a result. */
  'EXPIRED',
  /** A package was made, but access or rules changed before it was used. */
  'INVALIDATED',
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

/** What the connection to Jira was like; numbers only. */
export interface Diagnostics {
  throttled: number;
  retries: number;
  outages: number;
}

/** One package that was really built. Earlier ones stay listed. */
export interface PackageRevision {
  revision: number;
  state: 'COMPLETE' | 'PARTIAL';
  /** Only the newest valid revision can be downloaded. */
  status: 'valid' | 'replaced' | 'withdrawn';
  createdAt: string;
  closedAt: string | null;
  counts: RunCounts;
  largestFileBytes: number;
  partSizes: number[];
  manifestSha256: string;
  /** Downloads that passed the access check. */
  downloads: number;
  lastDownloadAt: string | null;
}

/** Metadata only: no work item keys, queries, file names or content. */
export interface RunRecord {
  schemaVersion: number;
  runId: string;
  /** Grows with every change; guards against conflicting updates. */
  version: number;
  /** Grows each time work starts again; calls from an older attempt are refused. */
  attempt: number;
  title: string;
  scopeType: ScopeType;
  plan: PlanState;
  state: RunState;
  startedAt: string;
  updatedAt: string;
  /** Work items requested when the run started, including ones Jira did not return. */
  requested: number;
  counts: RunCounts;
  revisions: PackageRevision[];
  diagnostics: Diagnostics;
  restrictedApproved: boolean;
  /** When the shared review record expires; null when it is not shared. */
  sharedUntil: string | null;
}

/** Kept with the run so that rules can be checked again without trusting the browser. */
export interface StoredRun extends RunRecord {
  content: ContentSelection;
  restricted: RestrictedApproval;
  reviewKey: string | null;
}

export interface StartRunInput {
  /** Chosen by the browser; repeating a request returns the same run. */
  requestId: string;
  title: string;
  scopeType: ScopeType;
  requested: number;
  content: ContentSelection;
  restricted: RestrictedApproval;
}

export interface RunPermit {
  runId: string;
  attempt: number;
  startedAt: string;
  limits: RunLimits;
  entitlement: Entitlement;
}

export interface RunReference {
  runId: string;
  attempt: number;
}

export interface RunSummaryInput extends RunReference {
  state: 'COMPLETE' | 'PARTIAL' | 'FAILED';
  counts: RunCounts;
  largestFileBytes: number;
  partSizes: number[];
  manifestSha256: string | null;
  diagnostics: Diagnostics;
}

export interface PackageReference extends RunReference {
  manifestSha256: string;
}

/** What somebody with a review code may see: results, never who made them. */
export interface ReviewRecord {
  title: string;
  state: RunState;
  startedAt: string;
  restrictedApproved: boolean;
  revisions: PackageRevision[];
  sharedUntil: string;
}

/** Site totals for administrators. Contains nothing about individual people. */
export interface UsageReport {
  from: string | null;
  runs: number;
  byState: Partial<Record<RunState, number>>;
  packages: number;
  downloads: number;
  bytes: number;
  diagnostics: Diagnostics;
  presets: number;
  retentionDays: number;
  /** True when there were more records than one report reads. */
  truncated: boolean;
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
  startRun: { in: StartRunInput; out: RunPermit };
  /** Checks plan and rules again before work continues, is retried or rebuilt. */
  continueRun: { in: RunReference; out: RunPermit };
  pauseRun: { in: RunReference; out: RunRecord };
  cancelRun: { in: RunReference; out: RunRecord };
  recordRunSummary: { in: RunSummaryInput; out: RunRecord };
  /** Must succeed before every download. `part` is null for the internal report. */
  authorizeDownload: { in: PackageReference & { part: number | null }; out: { revision: number } };
  withdrawPackage: { in: PackageReference; out: RunRecord };
  shareRun: { in: { runId: string }; out: { code: string; run: RunRecord } };
  unshareRun: { in: { runId: string }; out: RunRecord };
  getSharedRun: { in: { code: string }; out: ReviewRecord };
  listRuns: { in: undefined; out: RunRecord[] };
  deleteMyData: { in: undefined; out: PurgeResult };
  savePolicy: { in: Omit<SitePolicy, 'schemaVersion' | 'updatedAt'>; out: SitePolicy };
  getUsage: { in: undefined; out: UsageReport };
  purgeSiteData: { in: { confirm: string }; out: PurgeResult };
}
export type ApiName = keyof Api;
