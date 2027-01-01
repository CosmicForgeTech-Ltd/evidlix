import { EvidlixError } from '../../../../src/shared/errors';
import { BULK_SIZE, fileMeta, isSecured, type JiraClient, type RawIssue } from '../adapter/jira';
import { fileExclusion, fits, type FileTotals } from '../domain/files';
import type {
  CommentRecord,
  ExportPlan,
  FileMeta,
  FileRecord,
  IssueRecord,
  Reason,
} from '../domain/model';
import { commentRestriction, restrictedFiles, type RawComment } from '../domain/restrictions';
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
  readonly issues: IssueRecord[];
  private readonly reviewed: Map<string, FileMeta[]>;

  constructor(
    readonly plan: ExportPlan,
    private readonly jira: JiraClient,
    private readonly digester: Digester,
    private readonly onProgress: (progress: Progress) => void = () => undefined,
  ) {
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
        files: [],
        passes: 0,
      };
    });
  }

  /** Resolves when nothing is left to do; individual failures stay recorded. */
  async run(signal?: AbortSignal): Promise<void> {
    this.resetFailures();
    for (;;) {
      await this.loadContent(signal);
      await this.loadFiles(signal);
      if ((await this.verify(signal)) === 0) return;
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
        issue.passes = 0;
      }
      for (const file of issue.files) {
        if (file.state === 'failed') Object.assign(file, { state: 'pending', reason: null });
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

    const files = content.includeAttachments ? fileMeta(raw.fields.attachment) : [];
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
    this.applyComments(issue, comments);
    if (content.includeAttachments) this.applyFiles(issue, files, comments, commentsFailed);
    issue.state = 'done';
    issue.reason = null;
  }

  private applyComments(issue: IssueRecord, comments: RawComment[]): void {
    issue.comments = [];
    issue.commentLedger = [];
    if (!this.plan.content.includeComments) return;
    for (const comment of comments) {
      const reason = commentRestriction(comment);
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
    for (const file of all) {
      if (file.state === 'omitted') continue;
      if (file.state === 'done' || fits(totals, file.size, this.plan.limits)) {
        totals.count += 1;
        totals.bytes += file.size;
        if (file.state === 'pending') queue.push(file);
      } else {
        Object.assign(file, { state: 'omitted', reason: 'FILE_LIMIT_REACHED' });
      }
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
   * Confirms access to everything collected and re-reads work items that
   * changed since. Returns how many need another pass.
   */
  private async verify(signal?: AbortSignal): Promise<number> {
    this.report('verify');
    const included = this.issues.filter((issue) => issue.state === 'done');
    let repeat = 0;
    await pool(
      chunk(included, BULK_SIZE),
      2,
      async (batch) => {
        const result = await this.jira.bulkFetch(
          batch.map((issue) => issue.id),
          ['updated', 'security'],
          signal,
        );
        const current = new Map(result.issues.map((issue) => [issue.id, issue]));
        for (const issue of batch) {
          const now = current.get(issue.id);
          if (result.unreadable.has(issue.id)) fail(issue, 'READ_FAILED');
          else if (!now) drop(issue, 'ACCESS_REVOKED');
          else if (isSecured(now) && !this.plan.restricted.issues) drop(issue, 'SECURED_ISSUE');
          else if (updatedAt(now) !== issue.updated) {
            issue.passes += 1;
            if (issue.passes >= MAX_PASSES) {
              fail(issue, 'CHANGED_DURING_EXPORT');
            } else {
              issue.state = 'pending';
              repeat += 1;
            }
          }
        }
      },
      signal,
    );
    return repeat;
  }

  /** Re-checks access right before a package is handed over again. */
  async recheck(signal?: AbortSignal): Promise<void> {
    if ((await this.verify(signal)) > 0) await this.run(signal);
  }

  /**
   * Confirms access to what was collected without loading more. Items that
   * changed meanwhile drop back to unprocessed and are reported as such.
   */
  async recheckCollected(signal?: AbortSignal): Promise<void> {
    await this.verify(signal);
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
    files: [],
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
