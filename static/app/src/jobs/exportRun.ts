import { EvidlixError } from '../../../../src/shared/errors';
import type { RunLimits } from '../../../../src/shared/types';
import {
  BULK_SIZE,
  COMMENT_LIST_SIZE,
  fileMeta,
  isSecured,
  type JiraClient,
  type RawIssue,
} from '../adapter/jira';
import { fileExclusion, fits, type FileTotals } from '../domain/files';
import type {
  CommentRecord,
  ExportPlan,
  FileMeta,
  FileRecord,
  IssueRecord,
  Reason,
} from '../domain/model';
import {
  commentMark,
  commentRestrictions,
  fileListMark,
  restrictedFiles,
  type RawComment,
} from '../domain/restrictions';
import type { Digester } from '../export/digest';
import { chunk, pool } from './pool';

export type Phase = 'content' | 'files' | 'verify';

export interface Progress {
  phase: Phase;
  issuesDone: number;
  issuesTotal: number;
  filesDone: number;
  filesTotal: number;
  bytesDone: number;
  bytesTotal: number;
}

const ISSUE_CONCURRENCY = 4;
const FILE_CONCURRENCY = 3;
/** Access checks are small, so more of them may run at once. */
const CHECK_CONCURRENCY = 8;
/** How often one work item may be re-read because it changed meanwhile. */
const MAX_PASSES = 3;

/** Failures that affect every request, so the run pauses instead of continuing. */
const isSystemic = (error: unknown) =>
  error instanceof EvidlixError &&
  ['AUTH_REQUIRED', 'RATE_LIMITED', 'CANCELLED'].includes(error.code);

/**
 * Collects the approved content into memory.
 *
 * Work is tracked per work item and per file, so calling `run` again after a
 * pause, error or cancellation continues with whatever is still missing.
 */
export class ExportRun {
  /** Replaced when the backend grants other limits for the next attempt. */
  plan: ExportPlan;
  readonly issues: IssueRecord[];
  // Any mutation during a failed check must also invalidate the original ZIP on retry.
  private invalidated = false;
  private readonly reviewed: Map<string, FileMeta[]>;

  constructor(
    plan: ExportPlan,
    private readonly jira: JiraClient,
    private readonly digester: Digester,
    private readonly onProgress: (progress: Progress) => void = () => undefined,
  ) {
    this.plan = plan;
    this.reviewed = new Map(plan.preview.issues.map((issue) => [issue.id, issue.files]));
    this.issues = plan.preview.issues.map((issue) => {
      const reason: Reason | null = plan.excludedIssueIds.has(issue.id)
        ? 'USER_EXCLUDED'
        : issue.secured && !plan.restricted.issues
          ? 'SECURED_ISSUE'
          : null;
      return {
        id: issue.id,
        key: issue.key,
        state: reason ? 'omitted' : 'pending',
        reason,
        updated: '',
        fields: {},
        missingFields: [],
        comments: [],
        commentLedger: [],
        commentsFailed: false,
        commentMarks: new Map(),
        files: [],
        fileMark: '',
        passes: 0,
      };
    });
  }

  get diagnostics() {
    return this.jira.diagnostics;
  }

  useLimits(limits: RunLimits): void {
    this.plan = { ...this.plan, limits };
  }

  /** Resolves when nothing is left to do; individual failures stay recorded. */
  async run(signal?: AbortSignal): Promise<void> {
    for (const issue of this.issues) issue.passes = 0;
    this.resetFailures();
    for (;;) {
      await this.loadContent(signal);
      await this.loadFiles(signal);
      if ((await this.verify(signal)) === 0) {
        this.invalidated = false;
        return;
      }
    }
  }

  get hasRetryableFailures(): boolean {
    return this.issues.some(
      (issue) =>
        issue.state === 'pending' ||
        issue.state === 'failed' ||
        issue.commentsFailed ||
        issue.files.some((file) => file.state === 'failed' || file.state === 'pending'),
    );
  }

  private resetFailures(): void {
    for (const issue of this.issues) {
      if (issue.state === 'failed' || (issue.state === 'done' && issue.commentsFailed)) {
        issue.state = 'pending';
        issue.reason = null;
      }
      for (const file of issue.files) {
        // A limit may have been raised since; loading decides again.
        if (file.state === 'failed' || file.reason === 'FILE_LIMIT_REACHED') {
          Object.assign(file, { state: 'pending', reason: null });
        }
      }
    }
  }

  private async loadContent(signal?: AbortSignal): Promise<void> {
    const { content, fields } = this.plan;
    const wanted = [
      ...new Set([
        ...fields.map((field) => field.id),
        'updated',
        'security',
        ...(content.includeAttachments ? ['attachment'] : []),
      ]),
    ];
    const pending = this.issues.filter((issue) => issue.state === 'pending');
    await pool(
      chunk(pending, BULK_SIZE),
      2,
      async (batch) => {
        const result = await this.jira.bulkFetch(
          batch.map((issue) => issue.id),
          wanted,
          signal,
        );
        const found = new Map(result.issues.map((issue) => [issue.id, issue]));
        await pool(
          batch,
          ISSUE_CONCURRENCY,
          async (issue) => {
            if (result.unreadable.has(issue.id)) fail(issue, 'READ_FAILED');
            else await this.loadIssue(issue, found.get(issue.id), signal);
            this.report('content');
          },
          signal,
        );
      },
      signal,
    );
  }

  private async loadIssue(
    issue: IssueRecord,
    raw: RawIssue | undefined,
    signal?: AbortSignal,
  ): Promise<void> {
    const { content, restricted, fields } = this.plan;
    if (!raw) return drop(issue, 'ACCESS_REVOKED');
    if (isSecured(raw) && !restricted.issues) return drop(issue, 'SECURED_ISSUE');

    let files: FileMeta[];
    try {
      files = content.includeAttachments ? fileMeta(raw.fields.attachment) : [];
    } catch {
      return fail(issue, 'READ_FAILED');
    }
    // Comments are also needed to recognise files that arrived through restricted ones.
    let comments: RawComment[] = [];
    let commentsFailed = false;
    if (content.includeComments || files.length > 0) {
      try {
        comments = await this.jira.comments(issue.id, files.length > 0, signal);
      } catch (error) {
        if (isSystemic(error)) throw error;
        commentsFailed = true;
      }
    }

    issue.key = raw.key;
    issue.updated = updatedAt(raw);
    issue.fields = Object.fromEntries(fields.map(({ id }) => [id, raw.fields[id]]));
    issue.missingFields = fields.filter(({ id }) => !(id in raw.fields)).map(({ id }) => id);
    issue.commentsFailed = commentsFailed;
    issue.commentMarks = new Map(comments.map((comment) => [comment.id, commentMark(comment)]));
    issue.fileMark = fileListMark(files);
    this.applyComments(issue, comments);
    if (content.includeAttachments) this.applyFiles(issue, files, comments, commentsFailed);
    issue.state = 'done';
    issue.reason = null;
  }

  private applyComments(issue: IssueRecord, comments: RawComment[]): void {
    issue.comments = [];
    issue.commentLedger = [];
    if (!this.plan.content.includeComments) return;
    const restrictions = commentRestrictions(comments);
    for (const comment of comments) {
      const reason = restrictions.get(comment.id) ?? null;
      if (reason && !this.plan.restricted.comments) {
        issue.commentLedger.push({ id: comment.id, status: 'OMITTED', reason });
      } else {
        issue.comments.push(toComment(comment, reason !== null));
      }
    }
    issue.comments.sort((a, b) => order(a.created, b.created) || Number(a.id) - Number(b.id));
  }

  private applyFiles(
    issue: IssueRecord,
    files: FileMeta[],
    comments: RawComment[],
    commentsFailed: boolean,
  ): void {
    const { content, limits, excludedFileIds, restricted } = this.plan;
    const reviewed = this.reviewed.get(issue.id) ?? [];
    const known = new Set(reviewed.map((file) => file.id));
    const withheld = restricted.attachments
      ? new Map<string, Reason>()
      : restrictedFiles(files, comments);
    const previous = new Map(issue.files.map((file) => [file.id, file]));
    issue.files = files
      .sort((a, b) => Number(a.id) - Number(b.id))
      .map((file) => {
        let reason = fileExclusion(file, content, limits, excludedFileIds);
        reason ??= withheld.get(file.id) ?? null;
        if (!reason && commentsFailed && !restricted.attachments) reason = 'RESTRICTION_UNCERTAIN';
        // Files added after the review were never approved.
        if (!reason && !known.has(file.id)) reason = 'ADDED_AFTER_REVIEW';
        if (reason) return omittedFile(file, reason);
        const before = previous.get(file.id);
        // Jira attachments are immutable, so bytes already held stay valid.
        if (before?.state === 'done') return before;
        return { ...file, state: 'pending', reason: null, blob: null, sha256: null, crc32: 0 };
      });
    const present = new Set(files.map((file) => file.id));
    for (const file of reviewed) {
      if (present.has(file.id)) continue;
      const reason = fileExclusion(file, content, limits, excludedFileIds);
      issue.files.push(omittedFile(file, reason ?? 'REMOVED_FROM_JIRA'));
    }
  }

  private async loadFiles(signal?: AbortSignal): Promise<void> {
    const all = this.activeFiles();
    const totals: FileTotals = { count: 0, bytes: 0 };
    const queue: typeof all = [];
    const { content, limits, excludedFileIds } = this.plan;
    for (const file of all) {
      if (file.state === 'omitted' || file.state === 'failed') continue;
      // Limits can have changed since a file was collected, so they apply to all.
      const reason =
        fileExclusion(file, content, limits, excludedFileIds) ??
        (fits(totals, file.size, limits) ? null : 'FILE_LIMIT_REACHED');
      if (reason) {
        withhold(file, reason);
        continue;
      }
      totals.count += 1;
      totals.bytes += file.size;
      if (file.state === 'pending') queue.push(file);
    }
    this.report('files');
    await pool(
      queue,
      FILE_CONCURRENCY,
      async (file) => {
        try {
          const blob = await this.jira.file(file.id, signal);
          if (blob.size !== file.size) {
            Object.assign(file, { state: 'failed', reason: 'SIZE_MISMATCH' });
          } else {
            const digest = await this.digester.blob(blob);
            Object.assign(file, { ...digest, blob, state: 'done' });
          }
        } catch (error) {
          if (isSystemic(error)) throw error;
          Object.assign(file, { state: 'failed', reason: 'DOWNLOAD_FAILED' });
        }
        this.report('files');
      },
      signal,
    );
  }

  /**
   * Compares everything collected with what Jira shows this user right now.
   *
   * The time of the last change is not enough: access to a comment or file can
   * change without it. So every comment that was read is looked up again and
   * lists of files are compared. Returns how many items need to be read again.
   */
  private async verify(signal?: AbortSignal): Promise<number> {
    this.report('verify');
    const included = this.issues.filter((issue) => issue.state === 'done');
    const fields = ['updated', 'security'];
    if (this.plan.content.includeAttachments) fields.push('attachment');
    await pool(
      chunk(included, BULK_SIZE),
      2,
      async (batch) => {
        const result = await this.jira.bulkFetch(
          batch.map((issue) => issue.id),
          fields,
          signal,
        );
        const current = new Map(result.issues.map((issue) => [issue.id, issue]));
        for (const issue of batch) {
          const now = current.get(issue.id);
          if (result.unreadable.has(issue.id)) fail(issue, 'READ_FAILED');
          else if (!now) drop(issue, 'ACCESS_REVOKED');
          else if (isSecured(now) && !this.plan.restricted.issues) drop(issue, 'SECURED_ISSUE');
          else if (updatedAt(now) !== issue.updated || filesOf(now) !== issue.fileMark)
            stale(issue);
        }
      },
      signal,
    );
    await this.verifyComments(
      included.filter(
        (issue) =>
          issue.state === 'done' &&
          (issue.commentMarks.size > 0 || issue.files.some((file) => file.state === 'done')),
      ),
      signal,
    );
    return included.filter((issue) => issue.state === 'pending').length;
  }

  private async verifyComments(issues: IssueRecord[], signal?: AbortSignal): Promise<void> {
    const ids = issues.flatMap((issue) => [...issue.commentMarks.keys()]);
    const current = new Map<string, string>();
    await pool(
      chunk(ids, COMMENT_LIST_SIZE),
      2,
      async (batch) => {
        for (const comment of await this.jira.commentsById(batch, signal)) {
          current.set(comment.id, commentMark(comment));
        }
      },
      signal,
    );
    // A newly added restricted reference cannot be found by looking up old IDs.
    const doubtful = issues.filter(
      (issue) =>
        issue.files.some((file) => file.state === 'done') ||
        [...issue.commentMarks].some(([id, mark]) => current.get(id) !== mark),
    );
    // Ask the way they were first read before concluding that something changed.
    await pool(
      doubtful,
      ISSUE_CONCURRENCY,
      async (issue) => {
        let comments: RawComment[];
        try {
          comments = await this.jira.comments(issue.id, issue.files.length > 0, signal);
        } catch (error) {
          if (isSystemic(error)) throw error;
          return stale(issue);
        }
        const held = issue.files.filter((file) => file.state === 'done');
        if (held.length && !this.plan.restricted.attachments) {
          const denied = restrictedFiles(issue.files, comments);
          if (held.some((file) => denied.has(file.id))) return stale(issue);
        }
        const same =
          comments.length === issue.commentMarks.size &&
          comments.every((comment) => issue.commentMarks.get(comment.id) === commentMark(comment));
        if (!same) stale(issue);
      },
      signal,
    );
  }

  /**
   * The check before every download: is all of this package still visible and
   * unchanged? Anything that is not is marked, so that a rebuild leaves it out
   * or reads it again. Errors are passed on, and then nothing may be handed over.
   */
  async confirm(signal?: AbortSignal): Promise<boolean> {
    if (this.invalidated) return false;
    const before = this.issues.filter((issue) => issue.state === 'done').length;
    try {
      await this.verify(signal);

      await pool(
        this.activeFiles().filter((file) => file.state === 'done'),
        CHECK_CONCURRENCY,
        async (file) => {
          if (await this.jira.canReadFile(file.id, signal)) return;
          this.invalidated = true;
          withhold(file, 'ACCESS_REVOKED');
        },
        signal,
      );
    } finally {
      if (this.issues.filter((issue) => issue.state === 'done').length !== before)
        this.invalidated = true;
    }
    return !this.invalidated;
  }

  /** Reports also identify items which were omitted from the client ZIP. */
  async confirmReport(signal?: AbortSignal): Promise<boolean> {
    const omitted = this.issues.filter((issue) => issue.state !== 'done');
    for (const batch of chunk(omitted, BULK_SIZE)) {
      const result = await this.jira.bulkFetch(
        batch.map((issue) => issue.id),
        ['updated'],
        signal,
      );
      if (
        result.unreadable.size ||
        batch.some(
          (issue) => !result.issues.some((now) => now.id === issue.id && now.key === issue.key),
        )
      )
        return false;
    }
    let allowed = true;
    await pool(
      this.activeFiles().filter((file) => file.state !== 'done'),
      CHECK_CONCURRENCY,
      async (file) => {
        if (!(await this.jira.canReadFile(file.id, signal))) allowed = false;
      },
      signal,
    );
    return allowed;
  }

  /**
   * Confirms access to what was collected without loading more. Items that
   * changed meanwhile drop back to unprocessed and are reported as such.
   */
  async recheckCollected(signal?: AbortSignal): Promise<void> {
    this.invalidated = false;
    await this.confirm(signal);
    this.invalidated = false;
  }

  private activeFiles() {
    return this.issues.filter((issue) => issue.state === 'done').flatMap((issue) => issue.files);
  }

  private report(phase: Phase): void {
    const files = this.activeFiles().filter((file) => file.state !== 'omitted');
    const settled = files.filter((file) => file.state !== 'pending');
    const sum = (list: typeof files) => list.reduce((total, file) => total + file.size, 0);
    this.onProgress({
      phase,
      issuesDone: this.issues.filter((issue) => issue.state !== 'pending').length,
      issuesTotal: this.issues.length,
      filesDone: settled.length,
      filesTotal: files.length,
      bytesDone: sum(settled),
      bytesTotal: sum(files),
    });
  }
}

const updatedAt = ({ fields }: RawIssue) =>
  typeof fields.updated === 'string' ? fields.updated : '';

const order = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

const filesOf = ({ fields }: RawIssue): string => {
  try {
    return fileListMark(fileMeta(fields.attachment));
  } catch {
    return 'unreadable';
  }
};

/** Needs to be read again, unless it never holds still. */
function stale(issue: IssueRecord): void {
  issue.passes += 1;
  if (issue.passes >= MAX_PASSES) fail(issue, 'CHANGED_DURING_EXPORT');
  else issue.state = 'pending';
}

/** Takes a file out of the package and lets go of its bytes. */
function withhold(file: FileRecord, reason: Reason): void {
  Object.assign(file, { state: 'omitted', reason, blob: null, sha256: null, crc32: 0 });
}

function omittedFile(file: FileMeta, reason: Reason): FileRecord {
  return { ...file, state: 'omitted', reason, blob: null, sha256: null, crc32: 0 };
}

/** Forgets content the package may no longer contain. */
function clear(issue: IssueRecord): void {
  Object.assign(issue, {
    fields: {},
    missingFields: [],
    comments: [],
    commentLedger: [],
    commentsFailed: false,
    commentMarks: new Map(),
    files: [],
    fileMark: '',
  });
}

function drop(issue: IssueRecord, reason: Reason): void {
  clear(issue);
  Object.assign(issue, { state: 'omitted', reason });
}

function fail(issue: IssueRecord, reason: Reason): void {
  clear(issue);
  Object.assign(issue, { state: 'failed', reason });
}

function toComment(comment: RawComment, restricted: boolean): CommentRecord {
  return {
    id: comment.id,
    author: comment.author?.displayName ?? 'Unknown',
    created: comment.created ?? '',
    updated: comment.updated ?? '',
    body: comment.body,
    restricted,
  };
}
