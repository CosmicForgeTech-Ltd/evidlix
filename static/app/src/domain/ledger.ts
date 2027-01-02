import type { RunCounts } from '../../../../src/shared/types';
import {
  isDeliberate,
  type ExportPlan,
  type FinalState,
  type IssueRecord,
  type ItemStatus,
  type LedgerItem,
  type Reason,
} from './model';

/**
 * Accounts for everything that was requested.
 *
 * `cancelled` turns unprocessed work into explicit omissions, so nothing can
 * disappear from the record.
 */
export function buildLedger(
  plan: ExportPlan,
  issues: readonly IssueRecord[],
  /** Parts of included fields and comments that turned out not to be reproducible. */
  notReproduced: readonly LedgerItem[] = [],
): LedgerItem[] {
  const items: LedgerItem[] = [];
  const names = new Map(plan.fields.map((field) => [field.id, field.name]));
  const add = (item: Partial<LedgerItem> & Pick<LedgerItem, 'type' | 'status'>) =>
    items.push({ reason: null, issueKey: null, id: null, name: null, size: null, ...item });

  for (const issue of issues) {
    const status = statusOf(issue.state);
    add({
      type: 'issue',
      status,
      reason: issue.state === 'pending' ? 'CANCELLED' : issue.reason,
      issueKey: issue.key,
      id: issue.id,
    });
    if (status !== 'COMPLETE') continue;

    for (const id of issue.missingFields) {
      add({
        type: 'field',
        status: 'OMITTED',
        reason: 'FIELD_NOT_RETURNED',
        issueKey: issue.key,
        id,
        name: names.get(id) ?? id,
      });
    }
    if (plan.content.includeComments) {
      for (const comment of issue.comments) {
        add({ type: 'comment', status: 'COMPLETE', issueKey: issue.key, id: comment.id });
      }
      for (const entry of issue.commentLedger) {
        add({ type: 'comment', issueKey: issue.key, ...entry });
      }
      if (issue.commentsFailed) {
        add({
          type: 'comment',
          status: 'FAILED',
          reason: 'COMMENTS_UNAVAILABLE',
          issueKey: issue.key,
        });
      }
    }
    for (const file of issue.files) {
      add({
        type: 'attachment',
        status: statusOf(file.state),
        reason: file.state === 'pending' ? 'CANCELLED' : file.reason,
        issueKey: issue.key,
        id: file.id,
        name: file.filename,
        size: file.size,
      });
    }
  }
  for (const key of plan.preview.notAccessible) {
    add({ type: 'issue', status: 'OMITTED', reason: 'NOT_ACCESSIBLE', issueKey: key });
  }
  return [...items, ...notReproduced];
}

function statusOf(state: IssueRecord['state']): ItemStatus {
  if (state === 'done') return 'COMPLETE';
  return state === 'failed' ? 'FAILED' : 'OMITTED';
}

export function finalState(plan: ExportPlan, ledger: readonly LedgerItem[]): FinalState {
  const delivered = ledger.some((item) => item.type === 'issue' && item.status === 'COMPLETE');
  if (!delivered) return 'FAILED';
  const unexpected = ledger.some(
    (item) => item.status !== 'COMPLETE' && (item.reason === null || !isDeliberate(item.reason)),
  );
  // Search warnings mean Jira itself may have returned fewer matches than exist.
  return unexpected || plan.preview.limitReached || plan.preview.warnings.length > 0
    ? 'PARTIAL'
    : 'COMPLETE';
}

export function countLedger(ledger: readonly LedgerItem[]): RunCounts {
  const done = (type: LedgerItem['type']) =>
    ledger.filter((item) => item.type === type && item.status === 'COMPLETE');
  const files = done('attachment');
  return {
    issuesRequested: ledger.filter((item) => item.type === 'issue').length,
    issuesIncluded: done('issue').length,
    commentsIncluded: done('comment').length,
    filesIncluded: files.length,
    bytes: files.reduce((sum, item) => sum + (item.size ?? 0), 0),
    omitted: ledger.filter((item) => item.status === 'OMITTED').length,
    failed: ledger.filter((item) => item.status === 'FAILED').length,
  };
}

export interface ReasonGroup {
  type: LedgerItem['type'];
  reason: Reason;
  status: ItemStatus;
  count: number;
}

export function groupByReason(ledger: readonly LedgerItem[]): ReasonGroup[] {
  const groups = new Map<string, ReasonGroup>();
  for (const { type, status, reason } of ledger) {
    if (status === 'COMPLETE' || reason === null) continue;
    const id = `${type}:${reason}`;
    const group = groups.get(id);
    if (group) group.count += 1;
    else groups.set(id, { type, reason, status, count: 1 });
  }
  return [...groups.values()].sort((a, b) => b.count - a.count || (a.reason < b.reason ? -1 : 1));
}
