import { EvidlixError } from '../shared/errors';
import { LICENSED_LIMITS } from '../shared/limits';
import type {
  ContentSelection,
  PresetInput,
  RestrictedApproval,
  RunCounts,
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
    title: text(raw.title, 'title', 'Handover title', 120),
    scopeType: raw.scopeType as ScopeType,
    content: content(raw.content),
    restricted: restricted(raw.restricted),
  };
}

function counts(value: unknown): RunCounts {
  const raw = object(value, 'counts');
  const count = (key: keyof RunCounts, max = 10_000_000) => integer(raw[key], key, 'Count', 0, max);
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

const FINAL_STATES = ['COMPLETE', 'PARTIAL', 'FAILED', 'CANCELLED'] as const;

export function runSummaryInput(value: unknown): RunSummaryInput {
  const raw = object(value, 'summary');
  const state = FINAL_STATES.find((candidate) => candidate === raw.state);
  if (!state) fail('The run state is not valid.', 'state');
  const sha = raw.manifestSha256;
  if (sha !== null && (typeof sha !== 'string' || !/^[0-9a-f]{64}$/.test(sha))) {
    fail('The manifest checksum is not valid.', 'manifestSha256');
  }
  const summary: RunSummaryInput = {
    runId: recordId(raw.runId, 'runId'),
    state,
    counts: counts(raw.counts),
    parts: integer(raw.parts, 'parts', 'Parts', 0, 1000),
    manifestSha256: sha,
  };
  if (state === 'COMPLETE' && summary.counts.failed > 0) {
    fail('A run with failed items cannot be complete.', 'state');
  }
  return summary;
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
