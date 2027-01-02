import type {
  ContentSelection,
  RestrictedApproval,
  RunLimits,
  RunState,
  ScopeType,
} from '../../../../src/shared/types';

export type Scope =
  | { type: 'filter'; filterId: string; filterName: string }
  | { type: 'jql'; jql: string }
  | { type: 'keys'; keys: string[] };

export interface JiraField {
  id: string;
  name: string;
  custom: boolean;
  /** Jira's value type, e.g. "string", "user", "array". */
  type: string;
  containsPeople: boolean;
}

export interface FileMeta {
  id: string;
  filename: string;
  size: number;
  mimeType: string;
  created: string;
}

export interface PreviewIssue {
  id: string;
  key: string;
  summary: string;
  /** Protected by a Jira issue security level. */
  secured: boolean;
  files: FileMeta[];
}

export interface Preview {
  issues: PreviewIssue[];
  /** Requested keys Jira did not return: missing, or hidden from this user. */
  notAccessible: string[];
  /** Jira's estimate of all matches; null when the scope is a key list. */
  approximateTotal: number | null;
  limitReached: boolean;
  warnings: string[];
}

export const REASONS = {
  USER_EXCLUDED: 'Excluded by the person who prepared this package',
  TYPE_NOT_ALLOWED: 'File type was not selected',
  FILE_TOO_LARGE: 'File is larger than the selected maximum size',
  SECURED_ISSUE: 'Work item is protected by a security level',
  RESTRICTED_COMMENT: 'Comment is restricted to a group or role',
  INTERNAL_COMMENT: 'Comment is internal to the service team',
  RESTRICTED_FILE: 'File belongs to a restricted or internal comment',
  RESTRICTION_UNCERTAIN: 'Could not confirm that this item is unrestricted',
  FIELD_NOT_RETURNED: 'Field does not exist on this work item or is hidden',
  FILE_LIMIT_REACHED: 'Limit on the number or total size of files was reached',
  ISSUE_LIMIT_REACHED: 'Limit on the number of work items was reached',
  NOT_ACCESSIBLE: 'Not found, or not visible to the person who prepared this package',
  READ_FAILED: 'Work item could not be read',
  ADDED_AFTER_REVIEW: 'File was added after the selection was reviewed',
  REMOVED_FROM_JIRA: 'File was deleted in Jira after the selection was reviewed',
  ACCESS_REVOKED: 'Access was lost while the package was being prepared',
  COMMENTS_UNAVAILABLE: 'Comments could not be read',
  DOWNLOAD_FAILED: 'File could not be downloaded',
  SIZE_MISMATCH: 'Downloaded file did not match the size recorded in Jira',
  CHANGED_DURING_EXPORT: 'Work item kept changing while the package was being prepared',
  CONTENT_NOT_REPRODUCED: 'Some content could not be shown outside Jira',
  CANCELLED: 'The export was stopped before this item was processed',
} as const;
export type Reason = keyof typeof REASONS;

/** Reasons the preparer chose or approved; they do not make a result partial. */
const DELIBERATE: ReadonlySet<Reason> = new Set<Reason>([
  'USER_EXCLUDED',
  'TYPE_NOT_ALLOWED',
  'FILE_TOO_LARGE',
  'SECURED_ISSUE',
  'RESTRICTED_COMMENT',
  'INTERNAL_COMMENT',
  'RESTRICTED_FILE',
  'FIELD_NOT_RETURNED',
  'ADDED_AFTER_REVIEW',
]);
export const isDeliberate = (reason: Reason) => DELIBERATE.has(reason);

export type ItemStatus = 'COMPLETE' | 'OMITTED' | 'FAILED';
/** `content` is a part of a field or comment that is otherwise included. */
export type ItemType = 'issue' | 'comment' | 'attachment' | 'field' | 'content';

/** One line of the delivery ledger. Private details never enter the package. */
export interface LedgerItem {
  type: ItemType;
  status: ItemStatus;
  reason: Reason | null;
  issueKey: string | null;
  id: string | null;
  name: string | null;
  size: number | null;
}

export interface CommentRecord {
  id: string;
  author: string;
  created: string;
  updated: string;
  body: unknown;
  restricted: boolean;
}

export type WorkState = 'pending' | 'done' | 'omitted' | 'failed';

export interface FileRecord extends FileMeta {
  state: WorkState;
  reason: Reason | null;
  blob: Blob | null;
  sha256: string | null;
  crc32: number;
}

export interface IssueRecord {
  id: string;
  key: string;
  state: WorkState;
  reason: Reason | null;
  updated: string;
  fields: Record<string, unknown>;
  missingFields: string[];
  comments: CommentRecord[];
  commentLedger: { id: string; status: ItemStatus; reason: Reason }[];
  commentsFailed: boolean;
  /** State of every comment read, withheld ones included, to notice changes. */
  commentMarks: Map<string, string>;
  files: FileRecord[];
  /** State of the list of attached files when it was read. */
  fileMark: string;
  passes: number;
}

export interface Handover {
  title: string;
  recipient: string;
  preparedBy: string;
  note: string;
}

export interface ExportPlan {
  runId: string;
  startedAt: string;
  appVersion: string;
  scopeType: ScopeType;
  handover: Handover;
  content: ContentSelection;
  restricted: RestrictedApproval;
  /** Selected fields with their display names, in output order. */
  fields: JiraField[];
  limits: RunLimits;
  preview: Preview;
  excludedIssueIds: ReadonlySet<string>;
  excludedFileIds: ReadonlySet<string>;
}

export type FinalState = Extract<RunState, 'COMPLETE' | 'PARTIAL' | 'FAILED'>;
