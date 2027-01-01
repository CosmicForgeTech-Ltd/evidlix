import { EvidlixError } from '../../../../src/shared/errors';
import type { RunLimits } from '../../../../src/shared/types';
import { BULK_SIZE, scopeToJql, toPreviewIssue, type JiraClient } from '../adapter/jira';
import { compareKeys } from '../domain/keys';
import type { Preview, PreviewIssue, Scope } from '../domain/model';
import { chunk, pool } from './pool';

const PREVIEW_FIELDS = ['summary', 'attachment', 'security'];

/** Resolves a scope to the exact, bounded list of work items the user can see. */
export async function loadPreview(
  jira: JiraClient,
  scope: Scope,
  limits: RunLimits,
  signal?: AbortSignal,
): Promise<Preview> {
  let references: string[];
  let approximateTotal: number | null;
  let limitReached: boolean;
  let warnings: string[] = [];

  if (scope.type === 'keys') {
    if (scope.keys.length === 0) {
      throw new EvidlixError('VALIDATION_FAILED', 'Enter at least one key.', { field: 'scope' });
    }
    references = scope.keys.slice(0, limits.maxIssues);
    limitReached = scope.keys.length > references.length;
    approximateTotal = limitReached ? scope.keys.length : null;
  } else {
    const jql = scopeToJql(scope);
    const [found, count] = await Promise.all([
      jira.searchIds(jql, limits.maxIssues, signal),
      // The estimate is informative only; the search result is authoritative.
      jira.approximateCount(jql, signal).catch(() => null),
    ]);
    references = found.ids;
    limitReached = found.more;
    warnings = found.warnings;
    approximateTotal = count;
  }

  const issues = new Map<string, PreviewIssue>();
  const missing: string[] = [];
  await pool(
    chunk(references, BULK_SIZE),
    4,
    async (batch) => {
      const result = await jira.bulkFetch(batch, PREVIEW_FIELDS, signal);
      if (result.unreadable.size > 0) {
        throw new EvidlixError('PROVIDER_UNAVAILABLE', 'Jira could not return some work items.');
      }
      const found = result.issues.map(toPreviewIssue);
      const seen = new Set(found.flatMap((issue) => [issue.id, issue.key]));
      const absent = batch.filter((reference) => !seen.has(reference));
      // Moved issues come back under their new key, so confirm these one by one.
      const moved = found.some((issue) => !batch.includes(issue.id) && !batch.includes(issue.key));
      for (const reference of absent) {
        const again = moved
          ? (await jira.bulkFetch([reference], PREVIEW_FIELDS, signal)).issues
          : [];
        if (again.length === 0) missing.push(reference);
      }
      for (const issue of found) issues.set(issue.id, issue);
    },
    signal,
  );

  return {
    issues: [...issues.values()].sort((a, b) => compareKeys(a.key, b.key)),
    notAccessible: missing.sort(),
    approximateTotal,
    limitReached,
    warnings,
  };
}
