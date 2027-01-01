import type { ContentSelection, RunLimits } from '../../../../src/shared/types';
import type { FileMeta, Reason } from './model';

export function extensionOf(filename: string): string {
  const match = /\.([A-Za-z0-9]{1,15})$/.exec(filename);
  return match ? match[1].toLowerCase() : '';
}

/** Applies the selection rules to one file; null means the file is wanted. */
export function fileExclusion(
  file: FileMeta,
  content: ContentSelection,
  limits: RunLimits,
  excludedFileIds: ReadonlySet<string>,
): Reason | null {
  if (excludedFileIds.has(file.id)) return 'USER_EXCLUDED';
  const allowed = content.attachmentExtensions;
  if (allowed.length > 0 && !allowed.includes(extensionOf(file.filename))) {
    return 'TYPE_NOT_ALLOWED';
  }
  if (file.size > Math.min(content.maxFileBytes, limits.maxFileBytes)) return 'FILE_TOO_LARGE';
  return null;
}

export interface FileTotals {
  count: number;
  bytes: number;
}

/** Whether one more file still fits into the run. */
export function fits(totals: FileTotals, size: number, limits: RunLimits): boolean {
  return totals.count < limits.maxFiles && totals.bytes + size <= limits.maxTotalBytes;
}
