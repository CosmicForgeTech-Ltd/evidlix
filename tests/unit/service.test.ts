import { beforeEach, describe, expect, it } from 'vitest';
import { resolveEntitlement } from '../../src/billing/entitlement';
import type { InvocationContext } from '../../src/privacy/identity';
import { createService } from '../../src/service';
import { LICENSED_LIMITS, PREVIEW_LIMITS } from '../../src/shared/limits';
import type { ApiName, Preset, RunRecord, StartRunOutput } from '../../src/shared/types';
import { MemoryStore } from '../support/memoryStore';

const content = {
  fields: ['summary'],
  includeComments: true,
  includeAttachments: false,
  attachmentExtensions: ['pdf'],
  maxFileBytes: 1000,
};
const none = { comments: false, attachments: false, issues: false };
const run = { title: 'March', scopeType: 'jql', content, restricted: none };
const counts = {
  issuesRequested: 5,
  issuesIncluded: 5,
  commentsIncluded: 0,
  filesIncluded: 0,
  bytes: 0,
  omitted: 0,
  failed: 0,
};
const ctx = (
  accountId: string | undefined,
  extra: Partial<InvocationContext> = {},
): InvocationContext => ({
  accountId,
  cloudId: 'cloud-1',
  environmentType: 'PRODUCTION',
  license: { active: true },
  ...extra,
});

let store: MemoryStore;
let admin: boolean;
let now: Date;
let logs: Record<string, unknown>[];
let service: ReturnType<typeof createService>;

beforeEach(() => {
  store = new MemoryStore();
  admin = false;
  now = new Date('2026-12-01T00:00:00Z');
  logs = [];
  service = createService({
    store,
    isJiraAdmin: () => Promise.resolve(admin),
    licenseOverride: () => undefined,
    now: () => now,
    log: (entry) => logs.push(entry),
  });
});

async function ok<T>(name: ApiName, payload: unknown, context = ctx('alice')): Promise<T> {
  const result = await service.invoke(name, payload, context);
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
  return result.data as T;
}
async function code(name: ApiName, payload: unknown, context = ctx('alice')) {
  const result = await service.invoke(name, payload, context);
  return result.ok ? 'OK' : result.error.code;
}

describe('isolation', () => {
  it('keeps presets and history private to each user', async () => {
    const preset = await ok<Preset>('savePreset', { name: 'Mine', scope: null, content });
    const { runId } = await ok<StartRunOutput>('startRun', run);
    const bob = ctx('bob');
    expect(await ok('listPresets', undefined, bob)).toEqual([]);
    expect(await ok('listRuns', undefined, bob)).toEqual([]);
    expect(await code('savePreset', { ...preset, name: 'Stolen' }, bob)).toBe('VALIDATION_FAILED');
    expect(
      await code(
        'recordRunSummary',
        { runId, state: 'FAILED', counts, parts: 0, manifestSha256: null },
        bob,
      ),
    ).toBe('VALIDATION_FAILED');
    await ok('deletePreset', { id: preset.id }, bob);
    await ok('deleteMyData', undefined, bob);
    expect(await ok('listPresets', undefined)).toHaveLength(1);
    expect(await ok('listRuns', undefined)).toHaveLength(1);
  });

  it('ignores identities sent by the browser', async () => {
    await ok('savePreset', { name: 'Mine', scope: null, content });
    expect(
      await ok('listPresets', { accountId: 'alice', context: { accountId: 'alice' } }, ctx('bob')),
    ).toEqual([]);
  });

  it('derives different owners on different sites and never stores an account ID', async () => {
    await ok('savePreset', { name: 'One', scope: null, content }, ctx('5570:alice-id'));
    await ok(
      'savePreset',
      { name: 'Two', scope: null, content },
      ctx('5570:alice-id', { cloudId: 'cloud-2' }),
    );
    expect(new Set([...store.data.keys()].map((key) => key.split('#')[1])).size).toBe(2);
    expect(JSON.stringify([...store.data])).not.toContain('alice-id');
  });

  it.each([
    [ctx(undefined), 'AUTH_REQUIRED'],
    [ctx('unknown'), 'AUTH_REQUIRED'],
    [ctx('alice', { cloudId: undefined }), 'AUTH_REQUIRED'],
    [ctx('alice', { accountType: 'customer' }), 'FORBIDDEN'],
    [ctx('alice', { accountType: 'anonymous' }), 'FORBIDDEN'],
  ])('refuses every action without a licensed user (%#)', async (context, expected) => {
    for (const action of service.actions) expect(await code(action, {}, context)).toBe(expected);
  });
});

describe('administration', () => {
  const policy = {
    version: 0,
    allowRestricted: true,
    blockedFieldIds: ['customfield_1'],
    maxIssues: 5,
    maxFileBytes: 500,
    historyRetentionDays: 7,
  };

  it('is limited to Jira administrators and checked on the server', async () => {
    expect(await code('savePolicy', policy)).toBe('FORBIDDEN');
    expect(await code('purgeSiteData', { confirm: 'DELETE' })).toBe('FORBIDDEN');
    admin = true;
    expect(await code('savePolicy', policy)).toBe('OK');
    expect(await code('savePolicy', policy)).toBe('VALIDATION_FAILED');
    expect(await code('purgeSiteData', { confirm: 'delete' })).toBe('VALIDATION_FAILED');
  });

  it('enforces site rules when a run starts', async () => {
    const approved = { ...run, restricted: { ...none, comments: true } };
    expect(await code('startRun', approved)).toBe('FORBIDDEN');
    admin = true;
    await ok('savePolicy', policy);
    const started = await ok<StartRunOutput>('startRun', approved);
    expect(started.limits).toMatchObject({ maxIssues: 5, maxFileBytes: 500 });
    expect(store.ttl.get([...store.data.keys()].find((key) => key.startsWith('run#'))!)).toBe(7);
    expect(
      await code('startRun', { ...run, content: { ...content, fields: ['customfield_1'] } }),
    ).toBe('FORBIDDEN');
    expect(
      await code('recordRunSummary', {
        runId: started.runId,
        state: 'COMPLETE',
        counts: { ...counts, issuesIncluded: 6 },
        parts: 1,
        manifestSha256: null,
      }),
    ).toBe('LIMIT_REACHED');
  });

  it('removes all data, in bounded steps', async () => {
    admin = true;
    for (let i = 0; i < 1100; i += 1) store.data.set(`run#x#${i}`, {});
    expect(await ok('purgeSiteData', { confirm: 'DELETE' })).toEqual({
      deleted: 1000,
      done: false,
    });
    expect(await ok('purgeSiteData', { confirm: 'DELETE' })).toEqual({ deleted: 100, done: true });
    expect(store.data.size).toBe(0);
  });
});

describe('runs', () => {
  const sha = 'a'.repeat(64);
  it('can go from partial to complete, after which they never change', async () => {
    const { runId } = await ok<StartRunOutput>('startRun', run);
    const report = (state: string, extra = {}) =>
      ok<RunRecord>('recordRunSummary', {
        runId,
        state,
        counts,
        parts: 1,
        manifestSha256: sha,
        ...extra,
      });
    expect((await report('PARTIAL')).state).toBe('PARTIAL');
    expect((await report('COMPLETE')).state).toBe('COMPLETE');
    expect((await report('FAILED')).state).toBe('COMPLETE');
  });

  it('are listed newest first, and abandoned ones are not shown as running', async () => {
    await ok('startRun', { ...run, title: 'Old' });
    now = new Date('2026-12-01T07:00:00Z');
    await ok('startRun', { ...run, title: 'New' });
    const runs = await ok<RunRecord[]>('listRuns', undefined);
    expect(runs.map(({ title, state }) => [title, state])).toEqual([
      ['New', 'RUNNING'],
      ['Old', 'FAILED'],
    ]);
  });

  it('cannot claim completion with failures', async () => {
    const { runId } = await ok<StartRunOutput>('startRun', run);
    expect(
      await code('recordRunSummary', {
        runId,
        state: 'COMPLETE',
        counts: { ...counts, failed: 1 },
        parts: 1,
        manifestSha256: sha,
      }),
    ).toBe('VALIDATION_FAILED');
  });
});

describe('input validation', () => {
  it.each([
    [null],
    [{}],
    [{ name: '', scope: null, content }],
    [{ name: 'x'.repeat(81), scope: null, content }],
    [{ name: 'x', scope: { type: 'filter', filterId: '1 OR 1=1', filterName: 'f' }, content }],
    [{ name: 'x', scope: { type: 'keys', keys: [] }, content }],
    [{ name: 'x', scope: null, content: { ...content, fields: ['a b'] } }],
    [
      {
        name: 'x',
        scope: null,
        content: { ...content, maxFileBytes: LICENSED_LIMITS.maxFileBytes + 1 },
      },
    ],
    [{ name: 'x', scope: null, content: { ...content, attachmentExtensions: ['../x'] } }],
    [{ id: '#run#', version: 1, name: 'x', scope: null, content }],
  ])('rejects bad presets (%#)', async (payload) => {
    expect(await code('savePreset', payload)).toBe('VALIDATION_FAILED');
    expect(store.data.size).toBe(0);
  });

  it('drops unknown properties instead of storing them', async () => {
    const preset = await ok<Preset>('savePreset', {
      name: 'x',
      scope: null,
      content: { ...content, secret: 1 },
      restricted: { comments: true },
    });
    expect(JSON.stringify(preset)).not.toMatch(/secret|restricted/);
  });

  it('detects a preset edited elsewhere and limits how many exist', async () => {
    const preset = await ok<Preset>('savePreset', { name: 'x', scope: null, content });
    await ok('savePreset', { ...preset, name: 'y' });
    expect(await code('savePreset', { ...preset, name: 'z' })).toBe('VALIDATION_FAILED');
    for (let i = 1; i < 50; i += 1) await ok('savePreset', { name: `p${i}`, scope: null, content });
    expect(await code('savePreset', { name: 'one more', scope: null, content })).toBe(
      'LIMIT_REACHED',
    );
  });
});

describe('errors and logs', () => {
  it('hide internals and user input but carry a reference', async () => {
    store.failing = true;
    const result = await service.invoke(
      'savePreset',
      { name: 'PRIVATE-NAME', scope: null, content },
      ctx('alice-id'),
    );
    expect(result).toMatchObject({ ok: false, error: { code: 'PROVIDER_UNAVAILABLE' } });
    expect(JSON.stringify(result)).not.toContain('SENSITIVE');
    expect(JSON.stringify(logs)).not.toMatch(/SENSITIVE|PRIVATE-NAME|alice-id/);
    expect(logs[0].correlationId).toBe(!result.ok && result.error.correlationId);
  });
});

describe('licensing', () => {
  const at = new Date('2026-12-01T00:00:00Z');
  const past = '2026-11-01T00:00:00Z';
  it.each([
    [{ active: true }, 'PRODUCTION', undefined, 'active'],
    [{ active: true, isEvaluation: true }, 'PRODUCTION', undefined, 'evaluation'],
    [{ active: false, trialEndDate: past }, 'PRODUCTION', undefined, 'expired'],
    [{ active: false }, 'PRODUCTION', undefined, 'unlicensed'],
    [{}, 'PRODUCTION', undefined, 'unlicensed'],
    [undefined, 'PRODUCTION', undefined, 'unlicensed'],
    [undefined, undefined, undefined, 'unlicensed'],
    [undefined, 'PRODUCTION', 'active', 'unlicensed'],
    [undefined, 'DEVELOPMENT', undefined, 'development'],
    [undefined, 'STAGING', 'expired', 'expired'],
    [undefined, 'STAGING', 'trial', 'evaluation'],
  ] as const)('%j in %s with override %s is %s', (license, environment, override, expected) => {
    const plan = resolveEntitlement(license, environment, override, at);
    expect(plan.state).toBe(expected);
    expect(plan.limits).toBe(
      ['active', 'evaluation', 'development'].includes(expected) ? LICENSED_LIMITS : PREVIEW_LIMITS,
    );
  });

  it('caps a run when the subscription lapses but keeps saved data available', async () => {
    await ok('savePreset', { name: 'Kept', scope: null, content });
    const lapsed = ctx('alice', { license: { active: false, subscriptionEndDate: past } });
    expect((await ok<StartRunOutput>('startRun', run, lapsed)).limits.maxIssues).toBe(10);
    expect(await ok('listPresets', undefined, lapsed)).toHaveLength(1);
    expect(await code('deleteMyData', undefined, lapsed)).toBe('OK');
  });
});
