import { EvidlixError } from '../shared/errors';
import { LICENSED_LIMITS } from '../shared/limits';
import type {
  ContentSelection,
  Diagnostics,
  PackageReference,
  PresetInput,
  RestrictedApproval,
  RunCounts,
  RunReference,
  RunSummaryInput,
  SavedScope,
  ScopeType,
  SitePolicy,
  StartRunInput,
} from '../shared/types';

/** Everything arriving from the browser is untrusted and rebuilt field by field. */
type Raw = Record<string, unknown>;

function fail(message: string, field?: string): never {
  throw new EvidlixError('VALIDATION_FAILED', message, { field });
}

function object(value: unknown, field: string): Raw {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    fail('The request is not valid.', field);
  }
  return value as Raw;
}

export function text(value: unknown, field: string, label: string, max: number, min = 1): string {
  if (typeof value !== 'string') fail(`${label} must be text.`, field);
  // Control characters have no place in names and would corrupt log or file output.
  // eslint-disable-next-line no-control-regex
  const clean = value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  if (clean.length < min) fail(`${label} is required.`, field);
  if (clean.length > max) fail(`${label} must be ${max} characters or fewer.`, field);
  return clean;
}

function integer(value: unknown, field: string, label: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) {
    fail(`${label} must be a whole number from ${min} to ${max}.`, field);
  }
  return value;
}

function bool(value: unknown, field: string): boolean {
  if (typeof value !== 'boolean') fail('The request is not valid.', field);
  return value;
}

function stringList(
  value: unknown,
  field: string,
  label: string,
  max: number,
  pattern: RegExp,
): string[] {
  if (!Array.isArray(value)) fail(`${label} must be a list.`, field);
  if (value.length > max) fail(`${label} can have at most ${max} entries.`, field);
  const out = value.map((item) => {
    if (typeof item !== 'string' || !pattern.test(item)) {
      fail(`${label} contains an entry that is not valid.`, field);
    }
    return item;
  });
  return [...new Set(out)];
}

const FIELD_ID = /^[A-Za-z][A-Za-z0-9_.-]{0,99}$/;
const EXTENSION = /^[a-z0-9]{1,15}$/;
const ID = /^[a-z0-9-]{8,64}$/;

export function recordId(value: unknown, field = 'id'): string {
  if (typeof value !== 'string' || !ID.test(value)) fail('The identifier is not valid.', field);
  return value;
}

export function content(value: unknown): ContentSelection {
  const raw = object(value, 'content');
  return {
    fields: stringList(raw.fields, 'fields', 'Fields', 90, FIELD_ID),
    includeComments: bool(raw.includeComments, 'includeComments'),
    includeAttachments: bool(raw.includeAttachments, 'includeAttachments'),
    attachmentExtensions: stringList(
      raw.attachmentExtensions,
      'attachmentExtensions',
      'File types',
      50,
      EXTENSION,
    ),
    maxFileBytes: integer(
      raw.maxFileBytes,
      'maxFileBytes',
      'Maximum file size',
      1,
      LICENSED_LIMITS.maxFileBytes,
    ),
  };
}

function savedScope(value: unknown): SavedScope | null {
  if (value === null || value === undefined) return null;
  const raw = object(value, 'scope');
  if (raw.type === 'filter') {
    if (typeof raw.filterId !== 'string' || !/^\d{1,19}$/.test(raw.filterId)) {
      fail('The filter is not valid.', 'scope');
    }
    return {
      type: 'filter',
      filterId: raw.filterId,
      filterName: text(raw.filterName, 'scope', 'Filter name', 255),
    };
  }
  if (raw.type === 'jql') return { type: 'jql', jql: text(raw.jql, 'scope', 'JQL', 8000) };
  return fail('The scope is not valid.', 'scope');
}

export function presetInput(value: unknown): PresetInput {
  const raw = object(value, 'preset');
  const base = {
    name: text(raw.name, 'name', 'Preset name', 80),
    scope: savedScope(raw.scope),
    content: content(raw.content),
  };
  if (raw.id === undefined) return base;
  return {
    ...base,
    id: recordId(raw.id),
    version: integer(raw.version, 'version', 'Version', 1, Number.MAX_SAFE_INTEGER),
  };
}

function restricted(value: unknown): RestrictedApproval {
  const raw = object(value, 'restricted');
  return {
    comments: bool(raw.comments, 'restricted'),
    attachments: bool(raw.attachments, 'restricted'),
    issues: bool(raw.issues, 'restricted'),
  };
}

const SCOPES: readonly ScopeType[] = ['filter', 'jql', 'keys'];

export function startRunInput(value: unknown): StartRunInput {
  const raw = object(value, 'run');
  if (!SCOPES.includes(raw.scopeType as ScopeType)) fail('The scope is not valid.', 'scope');
  return {
    requestId: recordId(raw.requestId, 'requestId'),
    title: text(raw.title, 'title', 'Handover title', 120),
    scopeType: raw.scopeType as ScopeType,
    requested: integer(
      raw.requested,
      'scope',
      'The number of work items',
      1,
      LICENSED_LIMITS.maxIssues,
    ),
    content: content(raw.content),
    restricted: restricted(raw.restricted),
  };
}

const MAX_COUNT = 10_000_000;

function counts(value: unknown): RunCounts {
  const raw = object(value, 'counts');
  const count = (key: keyof RunCounts, max = MAX_COUNT) => integer(raw[key], key, 'Count', 0, max);
  return {
    issuesRequested: count('issuesRequested'),
    issuesIncluded: count('issuesIncluded'),
    commentsIncluded: count('commentsIncluded'),
    filesIncluded: count('filesIncluded'),
    bytes: count('bytes', Number.MAX_SAFE_INTEGER),
    omitted: count('omitted'),
    failed: count('failed'),
  };
}

function diagnostics(value: unknown): Diagnostics {
  const raw = object(value, 'diagnostics');
  const count = (key: keyof Diagnostics) => integer(raw[key], key, 'Count', 0, MAX_COUNT);
  return { throttled: count('throttled'), retries: count('retries'), outages: count('outages') };
}

export function runReference(value: unknown): RunReference {
  const raw = object(value, 'run');
  return {
    runId: recordId(raw.runId, 'runId'),
    attempt: integer(raw.attempt, 'attempt', 'Attempt', 1, MAX_COUNT),
  };
}

function checksum(value: unknown): string {
  if (typeof value !== 'string' || !/^[0-9a-f]{64}$/.test(value)) {
    fail('The manifest checksum is not valid.', 'manifestSha256');
  }
  return value;
}

export function packageReference(value: unknown): PackageReference {
  const raw = object(value, 'package');
  return { ...runReference(raw), manifestSha256: checksum(raw.manifestSha256) };
}

/** Null stands for the preparer's own report instead of a part of the package. */
export function partNumber(value: unknown): number | null {
  const { part } = object(value, 'package');
  return part === null ? null : integer(part, 'part', 'Part', 1, 1000);
}

export function reviewCode(value: unknown): string {
  const code = object(value, 'review').code;
  const clean = typeof code === 'string' ? code.trim().toLowerCase() : '';
  if (!/^[0-9a-f]{32}$/.test(clean)) fail('This is not a valid review code.', 'code');
  return clean;
}

const RESULTS = ['COMPLETE', 'PARTIAL', 'FAILED'] as const;

/** Rejects results that contradict themselves, whoever sent them. */
export function runSummaryInput(value: unknown): RunSummaryInput {
  const raw = object(value, 'summary');
  const state = RESULTS.find((candidate) => candidate === raw.state);
  if (!state) fail('The run state is not valid.', 'state');
  if (!Array.isArray(raw.partSizes) || raw.partSizes.length > 1000) {
    fail('The package parts are not valid.', 'partSizes');
  }
  const summary: RunSummaryInput = {
    ...runReference(raw),
    state,
    counts: counts(raw.counts),
    largestFileBytes: integer(
      raw.largestFileBytes,
      'largestFileBytes',
      'Largest file',
      0,
      Number.MAX_SAFE_INTEGER,
    ),
    partSizes: raw.partSizes.map((size) =>
      integer(size, 'partSizes', 'Part size', 1, Number.MAX_SAFE_INTEGER),
    ),
    manifestSha256: raw.manifestSha256 === null ? null : checksum(raw.manifestSha256),
    diagnostics: diagnostics(raw.diagnostics),
  };
  const contradiction = contradictionIn(summary);
  if (contradiction) fail(`The result is not consistent: ${contradiction}.`, 'summary');
  return summary;
}

function contradictionIn(summary: RunSummaryInput): string | null {
  const { state, counts: c, largestFileBytes: largest, partSizes, manifestSha256 } = summary;
  const stored = partSizes.reduce((sum, size) => sum + size, 0);
  const missing = c.issuesRequested - c.issuesIncluded;
  if (missing < 0) return 'more work items included than requested';
  if (c.omitted + c.failed < missing) return 'missing work items without a reason';
  if (c.issuesIncluded === 0 && (c.commentsIncluded > 0 || c.filesIncluded > 0)) {
    return 'content without work items';
  }
  if (largest > c.bytes || c.bytes > largest * c.filesIncluded) return 'file sizes do not add up';
  if (state === 'FAILED') {
    return c.issuesIncluded > 0 || partSizes.length > 0 || manifestSha256 !== null
      ? 'a failed run has no package'
      : null;
  }
  if (c.issuesIncluded === 0) return 'a package without work items';
  if (partSizes.length === 0 || manifestSha256 === null) return 'a package without its checksum';
  if (stored < c.bytes) return 'the package is smaller than its files';
  if (state === 'COMPLETE' && c.failed > 0) return 'failed items in a complete package';
  return null;
}

export function policyInput(value: unknown): Omit<SitePolicy, 'schemaVersion' | 'updatedAt'> {
  const raw = object(value, 'policy');
  return {
    version: integer(raw.version, 'version', 'Version', 0, Number.MAX_SAFE_INTEGER),
    allowRestricted: bool(raw.allowRestricted, 'allowRestricted'),
    blockedFieldIds: stringList(
      raw.blockedFieldIds,
      'blockedFieldIds',
      'Blocked fields',
      500,
      FIELD_ID,
    ),
    maxIssues: integer(
      raw.maxIssues,
      'maxIssues',
      'Maximum work items',
      1,
      LICENSED_LIMITS.maxIssues,
    ),
    maxFileBytes: integer(
      raw.maxFileBytes,
      'maxFileBytes',
      'Maximum file size',
      1,
      LICENSED_LIMITS.maxFileBytes,
    ),
    historyRetentionDays: integer(
      raw.historyRetentionDays,
      'historyRetentionDays',
      'History retention',
      1,
      365,
    ),
  };
}
