import { EvidlixError } from '../../../../src/shared/errors';
import type { Diagnostics } from '../../../../src/shared/types';
import type { FileMeta, JiraField, PreviewIssue, Scope } from '../domain/model';
import type { RawComment } from '../domain/restrictions';

export type RequestJira = (path: string, init?: RequestInit) => Promise<Response>;

export interface JiraDeps {
  request: RequestJira;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  random?: () => number;
  now?: () => number;
  onThrottle?: (waitMs: number) => void;
}

export interface BulkResult {
  issues: RawIssue[];
  /** Jira knows these but could not return them this time. */
  unreadable: Set<string>;
}

export interface RawIssue {
  id: string;
  key: string;
  fields: Record<string, unknown>;
}

const MAX_ATTEMPTS = 5;
/** Longer waits are handed back so the run can pause instead of appearing stuck. */
const MAX_WAIT_MS = 90_000;
const JSON_TIMEOUT_MS = 60_000;
const FILE_TIMEOUT_MS = 300_000;
/** Jira's ceiling when multi-value fields such as attachments are requested. */
export const BULK_SIZE = 100;
const COMMENT_PAGE = 100;
/** Jira's ceiling for reading comments by ID. */
export const COMMENT_LIST_SIZE = 1000;
/** Fresh starts when a list changes while its pages are being read. */
const LIST_ATTEMPTS = 3;

export const abortError = () => new EvidlixError('CANCELLED', 'The export was stopped.');

export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw abortError();
}

export function sleepFor(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortError());
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/** Settles with the promise, or rejects on abort or timeout: the bridge cannot cancel. */
function bounded<T>(work: Promise<T>, ms: number, signal?: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const cleanUp = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };
    const onAbort = () => {
      cleanUp();
      reject(abortError());
    };
    const timer = setTimeout(() => {
      cleanUp();
      reject(new Error('timeout'));
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
    work.then(
      (value) => {
        cleanUp();
        resolve(value);
      },
      (error: unknown) => {
        cleanUp();
        reject(error instanceof Error ? error : new Error('request failed'));
      },
    );
  });
}

function retryAfter(response: Response, now: number): number | null {
  const header = response.headers.get('retry-after');
  if (!header) return null;
  const seconds = Number(header);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(header);
  return Number.isNaN(date) ? null : Math.max(0, date - now);
}

/**
 * The only way the app reads Jira. Every call is a fixed endpoint made as the
 * signed-in user, so Jira applies that user's permissions to each request.
 */
export class JiraClient {
  /** Numbers only, so that they can be shown to support. */
  readonly diagnostics: Diagnostics = { throttled: 0, retries: 0, outages: 0 };
  private notBefore = 0;
  private readonly request: RequestJira;
  private readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
  private readonly random: () => number;
  private readonly now: () => number;
  private readonly onThrottle?: (waitMs: number) => void;

  constructor(deps: JiraDeps) {
    this.request = deps.request;
    this.sleep = deps.sleep ?? sleepFor;
    this.random = deps.random ?? Math.random;
    this.now = deps.now ?? Date.now;
    this.onThrottle = deps.onThrottle;
  }

  private async send(
    path: string,
    init: RequestInit,
    signal?: AbortSignal,
    timeout = JSON_TIMEOUT_MS,
  ): Promise<Response> {
    for (let attempt = 1; ; attempt += 1) {
      throwIfAborted(signal);
      // One throttled response slows every request down, not only its own.
      const wait = this.notBefore - this.now();
      if (wait > 0) await this.sleep(wait, signal);

      let response: Response | null;
      try {
        response = await bounded(this.request(path, init), timeout, signal);
      } catch (error) {
        if (error instanceof EvidlixError) throw error;
        response = null;
      }

      if (response?.ok) return response;
      const status = response?.status ?? 0;
      if (status === 401) {
        throw new EvidlixError('AUTH_REQUIRED', 'Your Jira session has ended. Sign in again.');
      }
      if (status === 403) {
        throw new EvidlixError('FORBIDDEN', 'Jira does not allow you to read this.');
      }
      if (status !== 0 && status !== 429 && status < 500) {
        throw new EvidlixError('VALIDATION_FAILED', await jiraMessage(response as Response));
      }

      const requested = response ? retryAfter(response, this.now()) : null;
      const backoff = Math.min(30_000, 500 * 2 ** attempt) * (0.75 + this.random() / 2);
      const delay = Math.max(requested ?? 0, requested === null ? backoff : 250);
      if (status === 429) this.diagnostics.throttled += 1;
      if (attempt >= MAX_ATTEMPTS || delay > MAX_WAIT_MS) {
        if (status !== 429) this.diagnostics.outages += 1;
        throw status === 429
          ? new EvidlixError('RATE_LIMITED', 'Jira is limiting requests. Resume later.', {
              retryAfterMs: delay,
            })
          : new EvidlixError('PROVIDER_UNAVAILABLE', 'Jira did not respond. Try again shortly.');
      }
      this.diagnostics.retries += 1;
      if (status === 429) {
        this.notBefore = Math.max(this.notBefore, this.now() + delay);
        this.onThrottle?.(delay);
      } else {
        await this.sleep(delay, signal);
      }
    }
  }

  private async get<T>(path: string, signal?: AbortSignal): Promise<T> {
    const response = await this.send(path, { headers: { Accept: 'application/json' } }, signal);
    return readJson<T>(response);
  }

  private async post<T>(path: string, body: unknown, signal?: AbortSignal): Promise<T> {
    const response = await this.send(
      path,
      {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      },
      signal,
    );
    return readJson<T>(response);
  }

  async listFields(signal?: AbortSignal): Promise<JiraField[]> {
    const raw = await this.get<
      { id: string; name: string; custom: boolean; schema?: { type?: string; items?: string } }[]
    >('/rest/api/3/field', signal);
    if (!Array.isArray(raw) || !raw.every(isNamed)) throw malformed();
    return raw
      .filter((field) => field.schema && !UNSUPPORTED_FIELDS.has(field.id))
      .map((field) => {
        const type = field.schema?.type ?? 'unknown';
        return {
          id: field.id,
          name: field.name,
          custom: field.custom,
          type,
          containsPeople: type === 'user' || field.schema?.items === 'user',
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  async searchFilters(
    name: string,
    signal?: AbortSignal,
  ): Promise<{ id: string; name: string; jql: string }[]> {
    const query = new URLSearchParams({
      maxResults: '50',
      expand: 'jql',
      orderBy: 'name',
      isSubstringMatch: 'true',
    });
    if (name) query.set('filterName', name);
    const page = await this.get<{ values: { id: string; name: string; jql?: string }[] }>(
      `/rest/api/3/filter/search?${query}`,
      signal,
    );
    if (!Array.isArray(page.values) || !page.values.every(isNamed)) throw malformed();
    return page.values.map(({ id, name: label, jql }) => ({ id, name: label, jql: jql ?? '' }));
  }

  async approximateCount(jql: string, signal?: AbortSignal): Promise<number> {
    const { count } = await this.post<{ count: number }>(
      '/rest/api/3/search/approximate-count',
      { jql },
      signal,
    );
    return count;
  }

  /** Collects at most `max` matching IDs and says whether more exist. */
  async searchIds(
    jql: string,
    max: number,
    signal?: AbortSignal,
  ): Promise<{ ids: string[]; more: boolean; warnings: string[] }> {
    const ids = new Set<string>();
    const warnings = new Set<string>();
    const tokens = new Set<string>();
    let nextPageToken: string | undefined;
    for (;;) {
      const page = await this.post<{
        issues?: { id?: unknown }[];
        nextPageToken?: string | null;
        isLast?: boolean;
        warnings?: unknown[];
      }>(
        '/rest/api/3/search/jql',
        {
          jql,
          fields: ['id'],
          maxResults: Math.min(5000, max + 1 - ids.size),
          ...(nextPageToken ? { nextPageToken } : {}),
        },
        signal,
      );
      if (!Array.isArray(page.issues)) throw malformed();
      let repeated = 0;
      for (const { id } of page.issues) {
        if (!isId(id)) throw malformed();
        if (ids.has(id)) repeated += 1;
        ids.add(id);
      }
      if (page.warnings?.length) warnings.add('Jira reported that this search may be incomplete.');
      // Items that move between pages can also be skipped, which nobody would notice.
      if (repeated > 0) {
        warnings.add('The search result changed while it was read, so it may be incomplete.');
      }
      if (ids.size > max)
        return { ids: [...ids].slice(0, max), more: true, warnings: [...warnings] };
      const token = page.nextPageToken ?? undefined;
      if (!token || page.isLast === true) {
        if (page.isLast === false) warnings.add('Jira ended the search before its last page.');
        break;
      }
      if (tokens.has(token) || repeated === page.issues.length) {
        warnings.add('Jira returned the same page twice, so the search may be incomplete.');
        break;
      }
      tokens.add(token);
      nextPageToken = token;
    }
    return { ids: [...ids], more: false, warnings: [...warnings] };
  }

  /**
   * Reads up to 100 issues. Jira silently leaves out issues the user cannot
   * see, so callers must compare the result with what they asked for.
   */
  async bulkFetch(
    issueIdsOrKeys: string[],
    fields: string[],
    signal?: AbortSignal,
  ): Promise<BulkResult> {
    const body = await this.post<{ issues?: RawIssue[]; issueErrors?: { id?: unknown }[] }>(
      '/rest/api/3/issue/bulkfetch',
      { issueIdsOrKeys, fields },
      signal,
    );
    if (!Array.isArray(body.issues) || !body.issues.every(isIssue)) throw malformed();
    return {
      issues: body.issues,
      unreadable: new Set((body.issueErrors ?? []).map((error) => String(error.id))),
    };
  }

  /**
   * Reads every comment of a work item, or fails. A list that changes between
   * pages is read again, because a comment could otherwise be skipped.
   */
  async comments(
    issueId: string,
    withRendered: boolean,
    signal?: AbortSignal,
  ): Promise<RawComment[]> {
    for (let attempt = 1; attempt <= LIST_ATTEMPTS; attempt += 1) {
      const found = await this.commentPages(issueId, withRendered, signal);
      if (found) return found;
    }
    throw new EvidlixError('PROVIDER_UNAVAILABLE', 'Jira did not return every comment.');
  }

  /** Null when the pages do not add up to one consistent list. */
  private async commentPages(
    issueId: string,
    withRendered: boolean,
    signal?: AbortSignal,
  ): Promise<RawComment[] | null> {
    const found = new Map<string, RawComment>();
    let total: number | undefined;
    for (;;) {
      const query = new URLSearchParams({
        startAt: String(found.size),
        maxResults: String(COMMENT_PAGE),
        orderBy: 'created',
      });
      if (withRendered) query.set('expand', 'renderedBody');
      const page = await this.get<{ comments?: RawComment[]; total?: number }>(
        `/rest/api/3/issue/${numericId(issueId)}/comment?${query}`,
        signal,
      );
      if (!Array.isArray(page.comments) || !page.comments.every(isComment)) throw malformed();
      if (typeof page.total !== 'number') throw malformed();
      total ??= page.total;
      const before = found.size;
      for (const comment of page.comments) found.set(comment.id, comment);
      const consistent =
        page.total === total && found.size === before + page.comments.length && found.size <= total;
      if (!consistent) return null;
      if (found.size === total) return [...found.values()];
      if (page.comments.length === 0) return null;
    }
  }

  /** Those of the given comments that this user can see right now. */
  async commentsById(ids: readonly string[], signal?: AbortSignal): Promise<RawComment[]> {
    const page = await this.post<{ values?: RawComment[] }>(
      '/rest/api/3/comment/list',
      { ids: ids.map((id) => Number(numericId(id))) },
      signal,
    );
    if (!Array.isArray(page.values) || !page.values.every(isComment)) throw malformed();
    return page.values;
  }

  /** Whether Jira still lets this user open a file, without downloading it. */
  async canReadFile(id: string, signal?: AbortSignal): Promise<boolean> {
    try {
      const file = await this.get<{ id?: unknown }>(
        `/rest/api/3/attachment/${numericId(id)}`,
        signal,
      );
      return String(file.id) === id;
    } catch (error) {
      // 403 and 404: no longer visible, whatever the reason.
      if (error instanceof EvidlixError && DENIED.has(error.code)) return false;
      throw error;
    }
  }

  async file(id: string, signal?: AbortSignal): Promise<Blob> {
    const response = await this.send(
      `/rest/api/3/attachment/content/${numericId(id)}?redirect=false`,
      {},
      signal,
      FILE_TIMEOUT_MS,
    );
    return response.blob();
  }
}

const DENIED: ReadonlySet<string> = new Set(['FORBIDDEN', 'VALIDATION_FAILED']);

const malformed = () =>
  new EvidlixError('PROVIDER_UNAVAILABLE', 'Jira sent an answer that could not be understood.');

async function readJson<T>(response: Response): Promise<T> {
  const body: unknown = await response.json().catch(() => null);
  if (typeof body !== 'object' || body === null) throw malformed();
  return body as T;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;
const isId = (value: unknown): value is string =>
  typeof value === 'string' && /^\d{1,19}$/.test(value);
const isNamed = (value: unknown) =>
  isRecord(value) && typeof value.id === 'string' && typeof value.name === 'string';
const isIssue = (value: unknown) =>
  isRecord(value) && isId(value.id) && typeof value.key === 'string' && isRecord(value.fields);
const isComment = (value: unknown) => isRecord(value) && isId(value.id);

/** Multi-record or derived data that needs its own handling or is out of scope. */
const UNSUPPORTED_FIELDS = new Set([
  'attachment',
  'comment',
  'worklog',
  'issuelinks',
  'subtasks',
  'security',
  'thumbnail',
  'issuekey',
  'watches',
  'votes',
]);

function numericId(id: string): string {
  if (!/^\d{1,19}$/.test(id)) {
    throw new EvidlixError('VALIDATION_FAILED', 'Jira returned an identifier that is not valid.');
  }
  return id;
}

async function jiraMessage(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as { errorMessages?: string[] };
    const message = body.errorMessages?.find((entry) => typeof entry === 'string');
    if (message) return message.slice(0, 300);
  } catch {
    // Not JSON: fall through to the generic message.
  }
  return response.status === 404
    ? 'Jira could not find this, or you do not have access to it.'
    : 'Jira did not accept the request.';
}

/** Describes attached files. An entry that makes no sense is an error, not a missing file. */
export function fileMeta(value: unknown): FileMeta[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw malformed();
  const files = new Map<string, FileMeta>();
  for (const raw of value as unknown[]) {
    if (!isRecord(raw) || !isId(raw.id) || typeof raw.filename !== 'string') throw malformed();
    if (!Number.isSafeInteger(raw.size) || Number(raw.size) < 0) throw malformed();
    const id = String(raw.id);
    files.set(id, {
      id,
      filename: raw.filename,
      size: Number(raw.size),
      mimeType: typeof raw.mimeType === 'string' ? raw.mimeType : 'application/octet-stream',
      created: typeof raw.created === 'string' ? raw.created : '',
    });
  }
  return [...files.values()];
}

export const isSecured = (issue: RawIssue) =>
  issue.fields.security !== undefined && issue.fields.security !== null;

export function toPreviewIssue(issue: RawIssue): PreviewIssue {
  return {
    id: issue.id,
    key: issue.key,
    summary: typeof issue.fields.summary === 'string' ? issue.fields.summary : '',
    secured: isSecured(issue),
    files: fileMeta(issue.fields.attachment),
  };
}

export function scopeToJql(scope: Exclude<Scope, { type: 'keys' }>): string {
  return scope.type === 'jql' ? scope.jql : `filter = ${numericId(scope.filterId)}`;
}
