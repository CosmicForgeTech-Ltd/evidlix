import { EvidlixError } from '../shared/errors';
import { MAX_REVISIONS, PACKAGE_MAX_AGE_MS, STALE_RUN_MS } from '../shared/limits';
import type {
  Entitlement,
  PackageRevision,
  RunLimits,
  RunRecord,
  RunState,
  RunSummaryInput,
  SitePolicy,
  StoredRun,
} from '../shared/types';

/** Every change of state that is allowed; anything else is refused. */
const NEXT: Record<RunState, readonly RunState[]> = {
  RUNNING: ['PAUSED', 'COMPLETE', 'PARTIAL', 'FAILED', 'CANCELLED'],
  PAUSED: ['RUNNING', 'CANCELLED'],
  COMPLETE: ['RUNNING', 'INVALIDATED'],
  PARTIAL: ['RUNNING', 'INVALIDATED'],
  FAILED: ['RUNNING'],
  INVALIDATED: ['RUNNING'],
  CANCELLED: [],
  EXPIRED: [],
};

const ENDED = 'This export has ended. Start a new handover.';

export function move(run: StoredRun, to: RunState, now: Date): StoredRun {
  if (!NEXT[run.state].includes(to)) throw new EvidlixError('VALIDATION_FAILED', ENDED);
  return { ...run, state: to, updatedAt: now.toISOString() };
}

/** Applies expiry, which nobody is there to record when a browser closes. */
export function current(run: StoredRun, now: Date): StoredRun {
  const shared = run.sharedUntil !== null && Date.parse(run.sharedUntil) > now.getTime();
  if (!shared && run.reviewKey) run = { ...run, sharedUntil: null, reviewKey: null };
  const open = run.state === 'RUNNING' || run.state === 'PAUSED';
  const stale = now.getTime() - Date.parse(run.updatedAt) > STALE_RUN_MS;
  return open && stale ? { ...run, state: 'EXPIRED' } : run;
}

export const latest = (run: RunRecord): PackageRevision | undefined => run.revisions.at(-1);

/** Ends the life of the newest package without forgetting that it existed. */
export function closeLatest(
  run: StoredRun,
  status: 'replaced' | 'withdrawn',
  now: Date,
): StoredRun {
  return {
    ...run,
    revisions: run.revisions.map((entry, index) =>
      index === run.revisions.length - 1 && entry.status === 'valid'
        ? { ...entry, status, closedAt: now.toISOString() }
        : entry,
    ),
  };
}

export function addRevision(run: StoredRun, input: RunSummaryInput, now: Date): StoredRun {
  const { state, manifestSha256 } = input;
  if (state === 'FAILED' || manifestSha256 === null) return run;
  const entry: PackageRevision = {
    revision: (latest(run)?.revision ?? 0) + 1,
    state,
    status: 'valid',
    createdAt: now.toISOString(),
    closedAt: null,
    counts: input.counts,
    largestFileBytes: input.largestFileBytes,
    partSizes: input.partSizes,
    manifestSha256,
    downloads: 0,
    lastDownloadAt: null,
  };
  return { ...run, revisions: [...run.revisions, entry].slice(-MAX_REVISIONS) };
}

/** Site rules and plan as they are now, applied to what the run was started with. */
export function assertAllowed(
  run: Pick<StoredRun, 'content' | 'restricted' | 'requested'>,
  policy: SitePolicy,
  plan: Entitlement,
  limits: RunLimits,
): void {
  if (Object.values(run.restricted).some(Boolean) && !policy.allowRestricted) {
    throw new EvidlixError(
      'FORBIDDEN',
      'A Jira administrator does not allow restricted content in exports on this site.',
      { field: 'restricted' },
    );
  }
  const blocked = run.content.fields.filter((id) => policy.blockedFieldIds.includes(id));
  if (blocked.length > 0) {
    throw new EvidlixError(
      'FORBIDDEN',
      `A Jira administrator has blocked ${blocked.length} of the selected fields from exports.`,
      { field: 'fields' },
    );
  }
  if (run.requested > limits.maxIssues) {
    throw overLimit(plan, `You can now export up to ${limits.maxIssues} work items at a time.`);
  }
}

/** Compares a finished package with the limits that apply now. */
export function assertWithinLimits(
  input: Pick<PackageRevision, 'counts' | 'largestFileBytes' | 'partSizes'>,
  run: Pick<StoredRun, 'content'>,
  plan: Entitlement,
  limits: RunLimits,
): void {
  const { counts, largestFileBytes, partSizes } = input;
  const ok =
    counts.issuesIncluded <= limits.maxIssues &&
    counts.filesIncluded <= limits.maxFiles &&
    counts.bytes <= limits.maxTotalBytes &&
    largestFileBytes <= Math.min(limits.maxFileBytes, run.content.maxFileBytes) &&
    partSizes.length <= limits.maxParts &&
    partSizes.every((size) => size <= limits.partBytes);
  if (!ok) throw overLimit(plan, 'This package is larger than your current plan or rules allow.');
}

function overLimit(plan: Entitlement, message: string): EvidlixError {
  return plan.full
    ? new EvidlixError('LIMIT_REACHED', message)
    : new EvidlixError('ENTITLEMENT_REQUIRED', `${message} A subscription raises the limits.`);
}

export function assertDownloadable(run: StoredRun, sha: string, part: number | null, now: Date) {
  const entry = latest(run);
  const live = run.state === 'COMPLETE' || run.state === 'PARTIAL';
  if (!live || !entry || entry.status !== 'valid' || entry.manifestSha256 !== sha) {
    throw new EvidlixError('FORBIDDEN', 'This package was replaced or withdrawn. Build it again.');
  }
  if (now.getTime() - Date.parse(entry.createdAt) > PACKAGE_MAX_AGE_MS) {
    throw new EvidlixError('FORBIDDEN', 'This package is more than a day old. Build it again.');
  }
  if (part !== null && part > entry.partSizes.length) {
    throw new EvidlixError('VALIDATION_FAILED', 'The package has no such part.');
  }
  return entry;
}

/** The part of a run that leaves the backend. */
export function visible(run: StoredRun): RunRecord {
  const { content: _content, restricted: _restricted, reviewKey: _key, ...record } = run;
  return record;
}
