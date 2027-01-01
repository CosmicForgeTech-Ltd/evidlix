import { resolveEntitlement, type LicenseLike } from './billing/entitlement';
import { ownerKey, randomId, type InvocationContext } from './privacy/identity';
import * as validate from './privacy/validate';
import { EvidlixError, type Result } from './shared/errors';
import {
  DEFAULT_RETENTION_DAYS,
  LICENSED_LIMITS,
  MAX_HISTORY_ROWS,
  MAX_PRESETS_PER_USER,
  PRESET_TTL_DAYS,
  STALE_RUN_MS,
} from './shared/limits';
import {
  SCHEMA_VERSION,
  type Api,
  type ApiName,
  type Entitlement,
  type Preset,
  type PurgeResult,
  type RunLimits,
  type RunRecord,
  type SitePolicy,
} from './shared/types';
import { APP_VERSION } from './shared/version';
import type { Store } from './storage/store';

export interface ServiceDeps {
  store: Store;
  /** Asks Jira whether the invoking user administers the site. */
  isJiraAdmin: () => Promise<boolean>;
  licenseOverride: () => string | undefined;
  now: () => Date;
  log: (entry: Record<string, string | number | boolean>) => void;
}

type Handler<K extends ApiName> = (
  payload: unknown,
  context: InvocationContext,
) => Promise<Api[K]['out']>;

const POLICY_KEY = 'policy';
const presetPrefix = (owner: string) => `preset#${owner}#`;
const runPrefix = (owner: string) => `run#${owner}#`;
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
        if (rounds++ >= PURGE_ROUNDS) return { deleted, done: false };
        // Always read the first page again: cursors are invalidated by deletes.
        const page = await store.list(prefix, PURGE_BATCH);
        if (page.results.length === 0) break;
        await store.deleteMany(page.results.map((row) => row.key));
        deleted += page.results.length;
      }
    }
    return { deleted, done: true };
  }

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
      const now = deps.now().toISOString();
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
      await store.set(presetPrefix(owner) + preset.id, preset, PRESET_TTL_DAYS);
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
      const input = validate.startRunInput(payload);
      const policy = await getPolicy();
      const entitlement = entitlementOf(context);
      const limits = effectiveLimits(entitlement, policy);

      const wantsRestricted = Object.values(input.restricted).some(Boolean);
      if (wantsRestricted && !policy.allowRestricted) {
        throw new EvidlixError(
          'FORBIDDEN',
          'A Jira administrator has not allowed restricted content in exports on this site.',
          { field: 'restricted' },
        );
      }
      const blocked = input.content.fields.filter((id) => policy.blockedFieldIds.includes(id));
      if (blocked.length > 0) {
        throw new EvidlixError(
          'FORBIDDEN',
          `A Jira administrator has blocked ${blocked.length} of the selected fields from exports.`,
          { field: 'fields' },
        );
      }

      const now = deps.now();
      // Newest first under the store's ascending key order.
      const order = (9_999_999_999_999 - now.getTime()).toString().padStart(13, '0');
      const run: RunRecord = {
        schemaVersion: SCHEMA_VERSION,
        runId: `${order}-${randomId()}`,
        title: input.title,
        scopeType: input.scopeType,
        plan: entitlement.state,
        state: 'RUNNING',
        startedAt: now.toISOString(),
        updatedAt: now.toISOString(),
        counts: {
          issuesRequested: 0,
          issuesIncluded: 0,
          commentsIncluded: 0,
          filesIncluded: 0,
          bytes: 0,
          omitted: 0,
          failed: 0,
        },
        parts: 0,
        manifestSha256: null,
        restrictedApproved: wantsRestricted,
      };
      await store.set(runPrefix(owner) + run.runId, run, policy.historyRetentionDays);
      return {
        runId: run.runId,
        startedAt: run.startedAt,
        limits,
        entitlement: { ...entitlement, limits },
      };
    },

    async recordRunSummary(payload, context) {
      const owner = ownerKey(context);
      const input = validate.runSummaryInput(payload);
      const key = runPrefix(owner) + input.runId;
      const run = await store.get<RunRecord>(key);
      if (!run) throw new EvidlixError('VALIDATION_FAILED', 'This run is not in your history.');
      // Repeated delivery of a finished run must not change it.
      if (run.state === 'COMPLETE') return run;

      const policy = await getPolicy();
      const limits = effectiveLimits(entitlementOf(context), policy);
      if (input.counts.issuesIncluded > limits.maxIssues) {
        throw new EvidlixError('LIMIT_REACHED', 'The run is larger than this plan allows.');
      }
      const updated: RunRecord = {
        ...run,
        state: input.state,
        counts: input.counts,
        parts: input.parts,
        manifestSha256: input.manifestSha256,
        updatedAt: deps.now().toISOString(),
      };
      await store.set(key, updated, policy.historyRetentionDays);
      return updated;
    },

    async listRuns(_payload, context) {
      const rows = await listAll<RunRecord>(runPrefix(ownerKey(context)), MAX_HISTORY_ROWS);
      const cutoff = deps.now().getTime() - STALE_RUN_MS;
      return rows.map(({ value }) =>
        value.state === 'RUNNING' && Date.parse(value.startedAt) < cutoff
          ? { ...value, state: 'FAILED' as const }
          : value,
      );
    },

    async deleteMyData(_payload, context) {
      const owner = ownerKey(context);
      return purge([presetPrefix(owner), runPrefix(owner)]);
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
      return purge(['']);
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
