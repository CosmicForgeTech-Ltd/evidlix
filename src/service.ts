import { isDeepStrictEqual } from 'node:util';
import { resolveEntitlement, type LicenseLike } from './billing/entitlement';
import * as runs from './jobs/runs';
import {
  newReviewCode,
  ownerKey,
  randomId,
  reviewHash,
  type InvocationContext,
} from './privacy/identity';
import * as validate from './privacy/validate';
import { EvidlixError, type Result } from './shared/errors';
import {
  DEFAULT_RETENTION_DAYS,
  LICENSED_LIMITS,
  MAX_HISTORY_ROWS,
  MAX_PRESETS_PER_USER,
  PRESET_TTL_DAYS,
  REVIEW_DAYS,
  USAGE_ROWS,
} from './shared/limits';
import {
  SCHEMA_VERSION,
  type Api,
  type ApiName,
  type Entitlement,
  type Preset,
  type PurgeResult,
  type RunLimits,
  type RunPermit,
  type SitePolicy,
  type StoredRun,
  type UsageReport,
} from './shared/types';
import { APP_VERSION } from './shared/version';
import type { Store } from './storage/store';

export interface ServiceDeps {
  store: Store;
  /** Asks Jira whether the invoking user administers the site. */
  isJiraAdmin: () => Promise<boolean>;
  licenseOverride: () => string | undefined;
  /** Emergency stop for new exports and downloads, set by the publisher. */
  exportsPaused: () => boolean;
  now: () => Date;
  wait: (ms: number) => Promise<void>;
  log: (entry: Record<string, string | number | boolean>) => void;
}

type Handler<K extends ApiName> = (
  payload: unknown,
  context: InvocationContext,
) => Promise<Api[K]['out']>;

const POLICY_KEY = 'policy';
const presetPrefix = (owner: string) => `preset#${owner}#`;
const runPrefix = (owner: string) => `run#${owner}#`;
const requestPrefix = (owner: string) => `request#${owner}#`;
const lockPrefix = (owner: string) => `lock#${owner}#`;
const reviewKey = (hash: string) => `review#${hash}`;
/** Say when data was deleted, so that work already under way cannot bring it back. */
const ERASED = 'erased#';
const erasedKey = (owner: string) => ERASED + owner;
const SITE = 'site';
/** Longer than any function may run, so the holder of an older lock is gone. */
const LOCK_MS = 30_000;
const GONE = 'This handover is no longer in your history. Start a new one.';
/** Bounds one purge invocation well inside the 25 second function limit. */
const PURGE_BATCH = 100;
const PURGE_ROUNDS = 10;
export const PURGE_CONFIRMATION = 'DELETE';

const DEFAULT_POLICY: SitePolicy = {
  schemaVersion: SCHEMA_VERSION,
  version: 0,
  allowRestricted: false,
  blockedFieldIds: [],
  maxIssues: LICENSED_LIMITS.maxIssues,
  maxFileBytes: LICENSED_LIMITS.maxFileBytes,
  historyRetentionDays: DEFAULT_RETENTION_DAYS,
  updatedAt: null,
};

export function createService(deps: ServiceDeps) {
  const { store } = deps;

  const getPolicy = async (): Promise<SitePolicy> => ({
    ...DEFAULT_POLICY,
    ...(await store.get<SitePolicy>(POLICY_KEY)),
  });

  const entitlementOf = (context: InvocationContext): Entitlement =>
    resolveEntitlement(
      context.license as LicenseLike | undefined,
      context.environmentType,
      deps.licenseOverride(),
      deps.now(),
    );

  const effectiveLimits = (plan: Entitlement, policy: SitePolicy): RunLimits => ({
    ...plan.limits,
    maxIssues: Math.min(plan.limits.maxIssues, policy.maxIssues),
    maxFileBytes: Math.min(plan.limits.maxFileBytes, policy.maxFileBytes),
  });

  const requireAdmin = async () => {
    if (!(await deps.isJiraAdmin())) {
      throw new EvidlixError('FORBIDDEN', 'Only Jira administrators can change these settings.');
    }
  };

  async function listAll<T>(prefix: string, max: number) {
    const rows: { key: string; value: T }[] = [];
    let cursor: string | undefined;
    do {
      const page = await store.list<T>(prefix, Math.min(100, max - rows.length), cursor);
      rows.push(...page.results);
      cursor = page.nextCursor;
    } while (cursor && rows.length < max);
    return rows;
  }

  async function purge(prefixes: string[]): Promise<PurgeResult> {
    let deleted = 0;
    let rounds = 0;
    for (const prefix of prefixes) {
      for (;;) {
        // Always read the first page again: cursors are invalidated by deletes.
        const page = await store.list<Partial<StoredRun> | null>(prefix, PURGE_BATCH);
        const rows = page.results.filter(({ key }) => !key.startsWith(ERASED));
        if (rows.length === 0) break;
        if (rounds++ >= PURGE_ROUNDS) return { deleted, done: false };
        const shared = rows.flatMap(({ value }) => value?.reviewKey ?? []);
        await store.deleteMany([...rows.map(({ key }) => key), ...shared]);
        deleted += rows.length;
      }
    }
    return { deleted, done: true };
  }

  /**
   * Writes unless the data was erased since `since`. The marker is written
   * before anything is deleted, so whichever side is later sees the other.
   */
  async function setUnlessErased(
    owner: string,
    key: string,
    value: unknown,
    ttlDays: number,
    since: number,
  ): Promise<void> {
    await store.set(key, value, ttlDays);
    const marks = await Promise.all([
      store.get<number>(erasedKey(owner)),
      store.get<number>(erasedKey(SITE)),
    ]);
    if (marks.some((mark) => mark !== undefined && mark >= since)) {
      await store.deleteMany([key]);
      throw new EvidlixError('CANCELLED', 'Your Evidlix data was deleted in the meantime.');
    }
  }

  const markErased = (owner: string) => store.set(erasedKey(owner), deps.now().getTime(), 1);

  async function readRun(owner: string, runId: string): Promise<StoredRun> {
    const run = await store.get<StoredRun>(runPrefix(owner) + runId);
    if (!run) throw new EvidlixError('FORBIDDEN', GONE);
    return runs.current(run, deps.now());
  }

  /**
   * Changes a run so that two callers can never both build on the same version.
   *
   * Forge storage has no compare-and-set for plain keys, but creating a key is
   * atomic: whoever creates the lock for a version may write the next one.
   */
  async function changeRun(
    owner: string,
    runId: string,
    change: (run: StoredRun) => StoredRun,
  ): Promise<StoredRun> {
    for (let tries = 0; tries < 8; tries += 1) {
      const run = await readRun(owner, runId);
      const next = change(run);
      if (next === run) return run;
      if (await lock(`${lockPrefix(owner)}${runId}#${run.version}`)) {
        const changed = { ...next, version: run.version + 1 };
        const { historyRetentionDays } = await getPolicy();
        await setUnlessErased(
          owner,
          runPrefix(owner) + runId,
          changed,
          historyRetentionDays,
          Date.parse(run.startedAt),
        );
        return changed;
      }
      await deps.wait(100 * (tries + 1));
    }
    throw new EvidlixError('PROVIDER_UNAVAILABLE', 'This export is being changed elsewhere.');
  }

  async function lock(name: string): Promise<boolean> {
    for (let turn = 0; turn < 5; turn += 1) {
      const key = `${name}#${turn}`;
      if (await store.create(key, deps.now().getTime(), 1)) return true;
      const since = await store.get<number>(key);
      // A younger lock is in use; an older one was left by a function that died.
      if (since === undefined || deps.now().getTime() - since < LOCK_MS) return false;
    }
    return false;
  }

  /** Calls from an attempt that was superseded, for example in another tab, are refused. */
  const sameAttempt = (run: StoredRun, attempt: number) => {
    if (run.attempt !== attempt) {
      throw new EvidlixError('VALIDATION_FAILED', 'This export was continued elsewhere.');
    }
    return run;
  };

  const assertOpen = () => {
    if (deps.exportsPaused()) {
      throw new EvidlixError(
        'PROVIDER_UNAVAILABLE',
        'Exports are paused while a problem is being fixed. Your settings and history are safe.',
      );
    }
  };

  /** Plan and rules as they are at this moment. */
  async function terms(context: InvocationContext) {
    const policy = await getPolicy();
    const plan = entitlementOf(context);
    const limits = effectiveLimits(plan, policy);
    return { policy, plan, limits, entitlement: { ...plan, limits } };
  }

  const permit = (
    run: StoredRun,
    { limits, entitlement }: Pick<RunPermit, 'limits' | 'entitlement'>,
  ): RunPermit => ({
    runId: run.runId,
    attempt: run.attempt,
    startedAt: run.startedAt,
    limits,
    entitlement,
  });

  const handlers: { [K in ApiName]: Handler<K> } = {
    async getBootstrap(_payload, context) {
      ownerKey(context);
      const policy = await getPolicy();
      const entitlement = entitlementOf(context);
      return {
        policy,
        entitlement: { ...entitlement, limits: effectiveLimits(entitlement, policy) },
        appVersion: APP_VERSION,
      };
    },

    async getEntitlement(_payload, context) {
      ownerKey(context);
      const entitlement = entitlementOf(context);
      return { ...entitlement, limits: effectiveLimits(entitlement, await getPolicy()) };
    },

    async listPresets(_payload, context) {
      const rows = await listAll<Preset>(presetPrefix(ownerKey(context)), MAX_PRESETS_PER_USER);
      return rows.map((row) => row.value).sort((a, b) => a.name.localeCompare(b.name));
    },

    async savePreset(payload, context) {
      const owner = ownerKey(context);
      const input = validate.presetInput(payload);
      const began = deps.now();
      const now = began.toISOString();
      const existing = input.id
        ? await store.get<Preset>(presetPrefix(owner) + input.id)
        : undefined;

      if (input.id) {
        if (!existing) {
          throw new EvidlixError('VALIDATION_FAILED', 'This preset no longer exists.');
        }
        if (existing.version !== input.version) {
          throw new EvidlixError(
            'VALIDATION_FAILED',
            'This preset was changed in another tab. Reload it and try again.',
          );
        }
      } else {
        const rows = await listAll(presetPrefix(owner), MAX_PRESETS_PER_USER);
        if (rows.length >= MAX_PRESETS_PER_USER) {
          throw new EvidlixError(
            'LIMIT_REACHED',
            `You can keep up to ${MAX_PRESETS_PER_USER} presets. Delete one to save another.`,
          );
        }
      }

      const preset: Preset = {
        schemaVersion: SCHEMA_VERSION,
        id: existing?.id ?? randomId(),
        name: input.name,
        scope: input.scope,
        content: input.content,
        version: (existing?.version ?? 0) + 1,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      };
      await setUnlessErased(
        owner,
        presetPrefix(owner) + preset.id,
        preset,
        PRESET_TTL_DAYS,
        began.getTime(),
      );
      return preset;
    },

    async deletePreset(payload, context) {
      const owner = ownerKey(context);
      const id = validate.recordId((payload as { id?: unknown } | undefined)?.id);
      await store.deleteMany([presetPrefix(owner) + id]);
      return { deleted: true };
    },

    async startRun(payload, context) {
      const owner = ownerKey(context);
      assertOpen();
      const input = validate.startRunInput(payload);
      const now = deps.now();
      const applied = await terms(context);
      const { requestId, ...request } = input;
      runs.assertAllowed(request, applied.policy, applied.plan, applied.limits);

      // Newest first under the store's ascending key order.
      const order = (9_999_999_999_999 - now.getTime()).toString().padStart(13, '0');
      const runId = `${order}-${randomId()}`;
      const requestKey = requestPrefix(owner) + requestId;
      if (!(await store.create(requestKey, runId, 1))) {
        const known = (await store.get<string>(requestKey)) ?? '';
        // The first request may still be writing the run.
        for (let tries = 1; tries <= 5; tries += 1) {
          if (await store.get(runPrefix(owner) + known)) break;
          await deps.wait(200 * tries);
        }
        const existing = await readRun(owner, known);
        const { title, scopeType, requested, content, restricted } = existing;
        if (
          !isDeepStrictEqual(request, { title, scopeType, requested, content, restricted }) ||
          existing.state !== 'RUNNING' ||
          existing.attempt !== 1
        ) {
          throw new EvidlixError(
            'VALIDATION_FAILED',
            'This request has already been used. Start a new export.',
          );
        }
        return permit(existing, applied);
      }
      const run: StoredRun = {
        ...request,
        schemaVersion: SCHEMA_VERSION,
        runId,
        version: 1,
        attempt: 1,
        plan: applied.plan.state,
        state: 'RUNNING',
        startedAt: now.toISOString(),
        updatedAt: now.toISOString(),
        counts: {
          issuesRequested: input.requested,
          issuesIncluded: 0,
          commentsIncluded: 0,
          filesIncluded: 0,
          bytes: 0,
          omitted: 0,
          failed: 0,
        },
        revisions: [],
        diagnostics: { throttled: 0, retries: 0, outages: 0 },
        restrictedApproved: Object.values(input.restricted).some(Boolean),
        sharedUntil: null,
        reviewKey: null,
      };
      await setUnlessErased(
        owner,
        runPrefix(owner) + runId,
        run,
        applied.policy.historyRetentionDays,
        now.getTime(),
      );
      return permit(run, applied);
    },

    async continueRun(payload, context) {
      const owner = ownerKey(context);
      assertOpen();
      const { runId, attempt } = validate.runReference(payload);
      const applied = await terms(context);
      const now = deps.now();
      const run = await changeRun(owner, runId, (found) => {
        sameAttempt(found, attempt);
        runs.assertAllowed(found, applied.policy, applied.plan, applied.limits);
        // Still RUNNING here means that the browser could not report its pause.
        const next = found.state === 'RUNNING' ? found : runs.move(found, 'RUNNING', now);
        return {
          ...runs.closeLatest(next, 'replaced', now),
          attempt: attempt + 1,
          plan: applied.plan.state,
          updatedAt: now.toISOString(),
        };
      });
      return permit(run, applied);
    },

    async pauseRun(payload, context) {
      const { runId, attempt } = validate.runReference(payload);
      const run = await changeRun(ownerKey(context), runId, (found) => {
        sameAttempt(found, attempt);
        return found.state === 'PAUSED' ? found : runs.move(found, 'PAUSED', deps.now());
      });
      return runs.visible(run);
    },

    async cancelRun(payload, context) {
      const { runId, attempt } = validate.runReference(payload);
      const run = await changeRun(ownerKey(context), runId, (found) => {
        sameAttempt(found, attempt);
        return found.state === 'CANCELLED' ? found : runs.move(found, 'CANCELLED', deps.now());
      });
      return runs.visible(run);
    },

    async recordRunSummary(payload, context) {
      const owner = ownerKey(context);
      const input = validate.runSummaryInput(payload);
      const applied = await terms(context);
      const run = await changeRun(owner, input.runId, (found) => {
        sameAttempt(found, input.attempt);
        const done = runs.latest(found);
        // Repeated delivery of the same result must not create a second package.
        if (found.state === input.state && done?.status === 'valid') {
          if (done.manifestSha256 === input.manifestSha256) return found;
        }
        if (input.counts.issuesRequested !== found.requested) {
          throw new EvidlixError('VALIDATION_FAILED', 'The result does not match the request.');
        }
        runs.assertAllowed(found, applied.policy, applied.plan, applied.limits);
        runs.assertWithinLimits(input, found, applied.plan, applied.limits);
        if (
          (!found.content.includeComments && input.counts.commentsIncluded > 0) ||
          (!found.content.includeAttachments && input.counts.filesIncluded > 0)
        ) {
          throw new EvidlixError('VALIDATION_FAILED', 'The result contains unrequested content.');
        }
        const now = deps.now();
        return {
          ...runs.addRevision(runs.move(found, input.state, now), input, now),
          counts: input.counts,
          diagnostics: input.diagnostics,
        };
      });
      deps.log({
        event: 'run',
        state: run.state,
        plan: run.plan,
        revision: runs.latest(run)?.revision ?? 0,
        attempt: run.attempt,
        msSinceStart: deps.now().getTime() - Date.parse(run.startedAt),
        omitted: run.counts.omitted,
        failed: run.counts.failed,
        ...run.diagnostics,
      });
      return runs.visible(run);
    },

    async authorizeDownload(payload, context) {
      const owner = ownerKey(context);
      assertOpen();
      const { runId, attempt, manifestSha256 } = validate.packageReference(payload);
      const part = validate.partNumber(payload);
      const applied = await terms(context);
      const now = deps.now();
      const run = await changeRun(owner, runId, (found) => {
        sameAttempt(found, attempt);
        const entry = runs.assertDownloadable(found, manifestSha256, part, now);
        runs.assertAllowed(found, applied.policy, applied.plan, applied.limits);
        runs.assertWithinLimits(entry, found, applied.plan, applied.limits);
        const counted = {
          ...entry,
          downloads: entry.downloads + (part === null ? 0 : 1),
          lastDownloadAt: part === null ? entry.lastDownloadAt : now.toISOString(),
        };
        return { ...found, revisions: [...found.revisions.slice(0, -1), counted] };
      });
      return { revision: runs.latest(run)?.revision ?? 0 };
    },

    async withdrawPackage(payload, context) {
      const { runId, attempt, manifestSha256 } = validate.packageReference(payload);
      const now = deps.now();
      const run = await changeRun(ownerKey(context), runId, (found) => {
        sameAttempt(found, attempt);
        if (runs.latest(found)?.manifestSha256 !== manifestSha256) return found;
        if (found.state === 'INVALIDATED') return found;
        return runs.closeLatest(runs.move(found, 'INVALIDATED', now), 'withdrawn', now);
      });
      return runs.visible(run);
    },

    async shareRun(payload, context) {
      const owner = ownerKey(context);
      const runId = validate.recordId((payload as { runId?: unknown } | undefined)?.runId);
      const code = newReviewCode();
      const key = reviewKey(reviewHash(code, context));
      const since = deps.now().getTime();
      const until = new Date(since + REVIEW_DAYS * 86_400_000).toISOString();
      let previous: string | null = null;
      const run = await changeRun(owner, runId, (found) => {
        if (found.revisions.length === 0) {
          throw new EvidlixError('VALIDATION_FAILED', 'Only exports with a package can be shared.');
        }
        previous = found.reviewKey;
        return { ...found, reviewKey: key, sharedUntil: until };
      });
      if (previous) await store.deleteMany([previous]);
      await setUnlessErased(owner, key, { owner, runId, until }, REVIEW_DAYS, since);
      return { code, run: runs.visible(run) };
    },

    async unshareRun(payload, context) {
      const runId = validate.recordId((payload as { runId?: unknown } | undefined)?.runId);
      let previous: string | null = null;
      const run = await changeRun(ownerKey(context), runId, (found) => {
        previous = found.reviewKey;
        return found.reviewKey ? { ...found, reviewKey: null, sharedUntil: null } : found;
      });
      if (previous) await store.deleteMany([previous]);
      return runs.visible(run);
    },

    async getSharedRun(payload, context) {
      const key = reviewKey(reviewHash(validate.reviewCode(payload), context));
      const link = await store.get<{ owner: string; runId: string; until: string }>(key);
      const run = link && (await store.get<StoredRun>(runPrefix(link.owner) + link.runId));
      // Unknown, expired and withdrawn codes look the same to the person asking.
      if (!run || run.reviewKey !== key || Date.parse(link.until) <= deps.now().getTime()) {
        throw new EvidlixError('FORBIDDEN', 'This code is not valid or is no longer shared.', {
          field: 'code',
        });
      }
      const { title, state, startedAt, restrictedApproved, revisions } = runs.current(
        run,
        deps.now(),
      );
      return { title, state, startedAt, restrictedApproved, revisions, sharedUntil: link.until };
    },

    async listRuns(_payload, context) {
      const rows = await listAll<StoredRun>(runPrefix(ownerKey(context)), MAX_HISTORY_ROWS);
      return rows.map(({ value }) => runs.visible(runs.current(value, deps.now())));
    },

    async deleteMyData(_payload, context) {
      const owner = ownerKey(context);
      await markErased(owner);
      return purge([
        presetPrefix(owner),
        runPrefix(owner),
        requestPrefix(owner),
        lockPrefix(owner),
      ]);
    },

    async getUsage() {
      await requireAdmin();
      const rows = await listAll<StoredRun>('run#', USAGE_ROWS);
      const presets = await listAll('preset#', USAGE_ROWS);
      const report: UsageReport = {
        from: null,
        runs: rows.length,
        byState: {},
        packages: 0,
        downloads: 0,
        bytes: 0,
        diagnostics: { throttled: 0, retries: 0, outages: 0 },
        presets: presets.length,
        retentionDays: (await getPolicy()).historyRetentionDays,
        truncated: rows.length >= USAGE_ROWS || presets.length >= USAGE_ROWS,
      };
      for (const { value } of rows) {
        const run = runs.current(value, deps.now());
        report.byState[run.state] = (report.byState[run.state] ?? 0) + 1;
        if (!report.from || run.startedAt < report.from) report.from = run.startedAt;
        report.bytes += run.counts.bytes;
        for (const entry of run.revisions) {
          report.packages += 1;
          report.downloads += entry.downloads;
        }
        for (const key of ['throttled', 'retries', 'outages'] as const) {
          report.diagnostics[key] += run.diagnostics[key];
        }
      }
      return report;
    },

    async savePolicy(payload, context) {
      ownerKey(context);
      await requireAdmin();
      const input = validate.policyInput(payload);
      const current = await getPolicy();
      if (current.version !== input.version) {
        throw new EvidlixError(
          'VALIDATION_FAILED',
          'These settings were changed by someone else. Reload the page and try again.',
        );
      }
      const policy: SitePolicy = {
        ...input,
        schemaVersion: SCHEMA_VERSION,
        version: current.version + 1,
        updatedAt: deps.now().toISOString(),
      };
      await store.set(POLICY_KEY, policy);
      return policy;
    },

    async purgeSiteData(payload, context) {
      ownerKey(context);
      await requireAdmin();
      if ((payload as { confirm?: unknown } | undefined)?.confirm !== PURGE_CONFIRMATION) {
        throw new EvidlixError('VALIDATION_FAILED', `Type ${PURGE_CONFIRMATION} to confirm.`, {
          field: 'confirm',
        });
      }
      await markErased(SITE);
      // The markers themselves expire after a day and hold only a time.
      return purge(['policy', 'preset#', 'run#', 'request#', 'lock#', 'review#']);
    },
  };

  /** Runs one action and converts every failure into a safe, typed envelope. */
  async function invoke<K extends ApiName>(
    name: K,
    payload: unknown,
    context: InvocationContext,
  ): Promise<Result<Api[K]['out']>> {
    const correlationId = randomId();
    const started = deps.now().getTime();
    try {
      // Who is asking comes first, before anything they sent is even looked at.
      ownerKey(context);
      const data = await handlers[name](payload, context);
      deps.log({ event: 'ok', action: name, correlationId, ms: deps.now().getTime() - started });
      return { ok: true, data };
    } catch (error) {
      const known =
        error instanceof EvidlixError
          ? error
          : new EvidlixError(
              'PROVIDER_UNAVAILABLE',
              'Evidlix could not reach Atlassian storage. Try again in a moment.',
            );
      known.correlationId = correlationId;
      // Only the error class is logged: messages could echo user input.
      deps.log({
        event: 'error',
        action: name,
        correlationId,
        code: known.code,
        kind: error instanceof Error ? error.name : 'unknown',
      });
      return { ok: false, error: known.toInfo() };
    }
  }

  return { invoke, actions: Object.keys(handlers) as ApiName[] };
}
