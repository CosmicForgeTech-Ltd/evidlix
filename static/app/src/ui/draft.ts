import { EvidlixError } from '../../../../src/shared/errors';
import type {
  Bootstrap,
  ContentSelection,
  Preset,
  RestrictedApproval,
  SavedScope,
  ScopeType,
} from '../../../../src/shared/types';
import type { Launch } from '../adapter/bridge';
import { parseIssueKeys } from '../domain/keys';
import type { Handover, Scope } from '../domain/model';

const MB = 1024 * 1024;

/** Everything the user has entered, kept as typed until it is used. */
export interface Draft {
  scopeType: ScopeType;
  filter: { id: string; name: string } | null;
  jql: string;
  keys: string;
  fields: string[];
  includeComments: boolean;
  includeAttachments: boolean;
  fileTypes: string;
  maxFileMb: string;
  restricted: RestrictedApproval;
  handover: Handover;
}

export function newDraft(launch: Launch, boot: Bootstrap): Draft {
  return {
    scopeType: launch.issueKeys.length > 0 ? 'keys' : launch.jql ? 'jql' : 'filter',
    filter: null,
    jql: launch.jql,
    keys: launch.issueKeys.join(', '),
    // Nothing is selected until the user selects it.
    fields: [],
    includeComments: false,
    includeAttachments: false,
    fileTypes: '',
    maxFileMb: String(Math.floor(boot.entitlement.limits.maxFileBytes / MB) || 1),
    restricted: { comments: false, attachments: false, issues: false },
    handover: { title: '', recipient: '', preparedBy: '', note: '' },
  };
}

export function scopeOf(draft: Draft): Scope {
  if (draft.scopeType === 'filter') {
    if (!draft.filter) {
      throw new EvidlixError('VALIDATION_FAILED', 'Choose a filter.', { field: 'scope' });
    }
    return { type: 'filter', filterId: draft.filter.id, filterName: draft.filter.name };
  }
  if (draft.scopeType === 'jql') {
    const jql = draft.jql.trim();
    if (!jql) throw new EvidlixError('VALIDATION_FAILED', 'Enter a JQL query.', { field: 'scope' });
    return { type: 'jql', jql };
  }
  const { keys, invalid } = parseIssueKeys(draft.keys);
  if (invalid.length > 0) {
    throw new EvidlixError(
      'VALIDATION_FAILED',
      `These are not valid keys: ${invalid.slice(0, 5).join(', ')}${invalid.length > 5 ? ' and more' : ''}.`,
      { field: 'scope' },
    );
  }
  if (keys.length === 0) {
    throw new EvidlixError('VALIDATION_FAILED', 'Enter at least one key, such as DEMO-1.', {
      field: 'scope',
    });
  }
  return { type: 'keys', keys };
}

export function contentOf(draft: Draft, maxFileBytes: number): ContentSelection {
  const types = draft.fileTypes
    .toLowerCase()
    .split(/[\s,;]+/)
    .map((type) => type.replace(/^\*?\./, ''))
    .filter(Boolean);
  const bad = types.find((type) => !/^[a-z0-9]{1,15}$/.test(type));
  if (draft.includeAttachments && bad) {
    throw new EvidlixError('VALIDATION_FAILED', `“${bad}” is not a file type. Try pdf or png.`, {
      field: 'fileTypes',
    });
  }
  const size = Number(draft.maxFileMb);
  if (draft.includeAttachments && !(size > 0 && size * MB <= maxFileBytes)) {
    throw new EvidlixError(
      'VALIDATION_FAILED',
      `Enter a size from 1 to ${Math.floor(maxFileBytes / MB)} MB.`,
      { field: 'maxFileMb' },
    );
  }
  return {
    fields: draft.fields,
    includeComments: draft.includeComments,
    includeAttachments: draft.includeAttachments,
    attachmentExtensions: draft.includeAttachments ? [...new Set(types)] : [],
    maxFileBytes: draft.includeAttachments ? Math.floor(size * MB) : maxFileBytes,
  };
}

/** Presets hold filters and JQL. Key lists are one-off selections and are not saved. */
export function savedScopeOf(draft: Draft): SavedScope | null {
  if (draft.scopeType === 'filter' && draft.filter) {
    return { type: 'filter', filterId: draft.filter.id, filterName: draft.filter.name };
  }
  return draft.scopeType === 'jql' && draft.jql.trim()
    ? { type: 'jql', jql: draft.jql.trim() }
    : null;
}

export function applyPreset(
  draft: Draft,
  preset: Preset,
  usableFields: ReadonlySet<string>,
  maxFileBytes: number,
): Draft {
  const { scope, content } = preset;
  return {
    ...draft,
    ...(scope?.type === 'filter'
      ? { scopeType: 'filter', filter: { id: scope.filterId, name: scope.filterName } }
      : scope?.type === 'jql'
        ? { scopeType: 'jql', jql: scope.jql }
        : {}),
    fields: content.fields.filter((id) => usableFields.has(id)),
    includeComments: content.includeComments,
    includeAttachments: content.includeAttachments,
    fileTypes: content.attachmentExtensions.join(', '),
    maxFileMb: String(Math.max(1, Math.floor(Math.min(content.maxFileBytes, maxFileBytes) / MB))),
    // Approval for restricted content is given per handover, never by a preset.
    restricted: { comments: false, attachments: false, issues: false },
  };
}
