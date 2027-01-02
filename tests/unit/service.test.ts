import { beforeEach, describe, expect, it } from 'vitest';
import { resolveEntitlement } from '../../src/billing/entitlement';
import type { InvocationContext } from '../../src/privacy/identity';
import { createService } from '../../src/service';
import { LICENSED_LIMITS, PREVIEW_LIMITS } from '../../src/shared/limits';
import type {
  ApiName,
  Preset,
  ReviewRecord,
  RunPermit,
  RunRecord,
  UsageReport,
} from '../../src/shared/types';
import { MemoryStore } from '../support/memoryStore';

const content = {
  fields: ['summary'],
  includeComments: true,
  includeAttachments: false,
  attachmentExtensions: ['pdf'],
  maxFileBytes: 1000,
};
const none = { comments: false, attachments: false, issues: false };
const start = { title: 'March', scopeType: 'jql', requested: 5, content, restricted: none };
let requests = 0;
/** A new request each time it is read, as the browser sends it. */
const run = {
  ...start,
  get requestId() {
    return `request-${String(++requests).padStart(8, '0')}`;
  },
};
const sha = 'a'.repeat(64);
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
let stopped: boolean;
let now: Date;
let logs: Record<string, unknown>[];
let service: ReturnType<typeof createService>;

beforeEach(() => {
  store = new MemoryStore();
  admin = false;
  stopped = false;
  now = new Date('2026-12-01T00:00:00Z');
  logs = [];
  service = createService({
    store,
    isJiraAdmin: () => Promise.resolve(admin),
    licenseOverride: () => undefined,
    exportsPaused: () => stopped,
    now: () => now,
    wait: () => Promise.resolve(),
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

const summaryOf = (
  reference: { runId: string; attempt: number },
  change: Record<string, unknown> = {},
) => ({
  runId: reference.runId,
  attempt: reference.attempt,
  state: 'COMPLETE',
  counts,
  largestFileBytes: 0,
  partSizes: [5000],
  manifestSha256: sha,
  diagnostics: { throttled: 1, retries: 2, outages: 0 },
  ...change,
});
const packageOf = ({ runId, attempt }: RunPermit, part: number | null = 1) => ({
  runId,
  attempt,
  manifestSha256: sha,
  part,
});
/** A run with one finished package. */
async function finished(extra: Partial<typeof start> = {}) {
  const permit = await ok<RunPermit>('startRun', { ...run, ...extra });
  await ok('recordRunSummary', summaryOf(permit));
  return permit;
}
const stored = (kind: string) => [...store.data.keys()].filter((key) => key.startsWith(kind));

describe('isolation', () => {
  it('keeps presets and history private to each user', async () => {
    const preset = await ok<Preset>('savePreset', { name: 'Mine', scope: null, content });
    const { runId } = await ok<RunPermit>('startRun', run);
    const bob = ctx('bob');
    expect(await ok('listPresets', undefined, bob)).toEqual([]);
    expect(await ok('listRuns', undefined, bob)).toEqual([]);
    expect(await code('savePreset', { ...preset, name: 'Stolen' }, bob)).toBe('VALIDATION_FAILED');
    expect(await code('recordRunSummary', summaryOf({ runId, attempt: 1 }), bob)).toBe('FORBIDDEN');
    for (const action of ['continueRun', 'pauseRun', 'cancelRun'] as const) {
      expect(await code(action, { runId, attempt: 1 }, bob)).toBe('FORBIDDEN');
    }
    expect(await code('shareRun', { runId }, bob)).toBe('FORBIDDEN');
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
    const approved = {
      ...start,
      requestId: 'request-approved',
      restricted: { ...none, comments: true },
    };
    expect(await code('startRun', approved)).toBe('FORBIDDEN');
    admin = true;
    await ok('savePolicy', policy);
    const started = await ok<RunPermit>('startRun', approved);
    expect(started.limits).toMatchObject({ maxIssues: 5, maxFileBytes: 500 });
    expect(store.ttl.get(stored('run#')[0])).toBe(7);
    expect(
      await code('startRun', { ...run, content: { ...content, fields: ['customfield_1'] } }),
    ).toBe('FORBIDDEN');
    expect(await code('startRun', { ...run, requested: 6 })).toBe('LIMIT_REACHED');
  });

  it('removes all data, in bounded steps', async () => {
    admin = true;
    for (let i = 0; i < 1100; i += 1) store.data.set(`run#x#${i}`, {});
    expect(await ok('purgeSiteData', { confirm: 'DELETE' })).toEqual({
      deleted: 1000,
      done: false,
    });
    expect(await ok('purgeSiteData', { confirm: 'DELETE' })).toEqual({ deleted: 100, done: true });
    expect(stored('erased#')).toHaveLength(1);
    expect(store.data.size).toBe(1);
  });
});

describe('runs', () => {
  const states = async () => (await ok<RunRecord[]>('listRuns', undefined)).map((r) => r.state);

  it('return the same run when a start request is repeated', async () => {
    const request = { ...start, requestId: 'request-repeated' };
    const answers = await Promise.all([1, 2, 3].map(() => ok<RunPermit>('startRun', request)));
    expect(new Set(answers.map((answer) => answer.runId)).size).toBe(1);
    expect(stored('run#')).toHaveLength(1);
  });

  it('keep every package, and say which one counts', async () => {
    const first = await finished();
    now = new Date('2026-12-01T01:00:00Z');
    const second = await ok<RunPermit>('continueRun', first);
    expect(second.attempt).toBe(2);
    const other = 'b'.repeat(64);
    const record = await ok<RunRecord>(
      'recordRunSummary',
      summaryOf(second, { state: 'PARTIAL', manifestSha256: other }),
    );
    expect(record.state).toBe('PARTIAL');
    expect(
      record.revisions.map(({ revision, state, status, manifestSha256, closedAt }) => [
        revision,
        state,
        status,
        manifestSha256,
        closedAt,
      ]),
    ).toEqual([
      [1, 'COMPLETE', 'replaced', sha, '2026-12-01T01:00:00.000Z'],
      [2, 'PARTIAL', 'valid', other, null],
    ]);
    expect(record.diagnostics).toEqual({ throttled: 1, retries: 2, outages: 0 });
    // The rules a run was started with stay in the backend.
    expect(record).not.toHaveProperty('content');
  });

  it('accept a repeated result once, and nothing from an older attempt', async () => {
    const permit = await ok<RunPermit>('startRun', run);
    await Promise.all([1, 2, 3, 4].map(() => ok('recordRunSummary', summaryOf(permit))));
    const [record] = await ok<RunRecord[]>('listRuns', undefined);
    expect(record.revisions).toHaveLength(1);
    await ok('continueRun', permit);
    for (const [action, payload] of [
      ['recordRunSummary', summaryOf(permit)],
      ['authorizeDownload', packageOf(permit)],
      ['withdrawPackage', packageOf(permit)],
      ['pauseRun', permit],
      ['cancelRun', permit],
      ['continueRun', permit],
    ] as const) {
      expect(await code(action, payload)).toBe('VALIDATION_FAILED');
    }
  });

  it('let only one of several simultaneous retries proceed', async () => {
    const permit = await finished();
    const answers = await Promise.all([1, 2, 3, 4, 5].map(() => code('continueRun', permit)));
    expect(answers.sort()).toEqual(['OK', ...Array<string>(4).fill('VALIDATION_FAILED')]);
  });

  it('lose no update when many calls change one run at once', async () => {
    const permit = await finished();
    const answers = await Promise.all(
      [1, 2, 3, 4].map(() => code('authorizeDownload', packageOf(permit))),
    );
    expect(answers).toEqual(['OK', 'OK', 'OK', 'OK']);
    const [record] = await ok<RunRecord[]>('listRuns', undefined);
    expect(record.revisions[0].downloads).toBe(4);
  });

  it('recover when a function died while it held the lock', async () => {
    const permit = await ok<RunPermit>('startRun', run);
    await store.create(`lock#${stored('run#')[0].slice(4)}#1#0`, now.getTime(), 1);
    expect(await code('pauseRun', permit)).toBe('PROVIDER_UNAVAILABLE');
    now = new Date(now.getTime() + 31_000);
    expect(await code('pauseRun', permit)).toBe('OK');
  });

  it('move only along allowed transitions', async () => {
    const permit = await ok<RunPermit>('startRun', run);
    await ok('pauseRun', permit);
    await ok('pauseRun', permit);
    expect(await states()).toEqual(['PAUSED']);
    expect(await code('recordRunSummary', summaryOf(permit))).toBe('VALIDATION_FAILED');
    const resumed = await ok<RunPermit>('continueRun', permit);
    await ok('cancelRun', resumed);
    await ok('cancelRun', resumed);
    for (const action of ['continueRun', 'pauseRun'] as const) {
      expect(await code(action, resumed)).toBe('VALIDATION_FAILED');
    }
    expect(await code('recordRunSummary', summaryOf(resumed))).toBe('VALIDATION_FAILED');
    expect(await states()).toEqual(['CANCELLED']);
  });

  it('are listed newest first, and abandoned ones expire', async () => {
    const old = await ok<RunPermit>('startRun', { ...run, title: 'Old' });
    now = new Date('2026-12-01T07:00:00Z');
    await ok('startRun', { ...run, title: 'New' });
    const runs = await ok<RunRecord[]>('listRuns', undefined);
    expect(runs.map(({ title, state }) => [title, state])).toEqual([
      ['New', 'RUNNING'],
      ['Old', 'EXPIRED'],
    ]);
    expect(await code('recordRunSummary', summaryOf(old))).toBe('VALIDATION_FAILED');
  });

  const failed = { state: 'FAILED', partSizes: [], manifestSha256: null };
  const withCounts = (change: Partial<typeof counts>) => ({ counts: { ...counts, ...change } });
  const empty = withCounts({ issuesIncluded: 0, omitted: 5 });
  it.each([
    ['failures in a complete package', withCounts({ failed: 1 })],
    ['more included than requested', withCounts({ issuesIncluded: 6 })],
    ['another number requested', withCounts({ issuesRequested: 4, issuesIncluded: 4 })],
    ['missing items without a reason', withCounts({ issuesIncluded: 4 })],
    ['negative counts', withCounts({ omitted: -1 })],
    ['fractions', withCounts({ omitted: 0.5 })],
    ['numbers as text', { counts: { ...counts, bytes: '0' } }],
    ['bytes without files', withCounts({ bytes: 10 })],
    ['files that were not requested', { ...withCounts({ filesIncluded: 1 }) }],
    ['a file larger than all of them', { largestFileBytes: 1 }],
    ['a package without a checksum', { manifestSha256: null }],
    ['a malformed checksum', { manifestSha256: 'A'.repeat(64) }],
    ['a package without parts', { partSizes: [] }],
    ['an empty part', { partSizes: [0] }],
    ['a failed run with a package', { state: 'FAILED' }],
    ['a failed run that delivered something', failed],
    ['a complete run that delivered nothing', empty],
    [
      'content without work items',
      { ...failed, ...withCounts({ ...empty.counts, commentsIncluded: 1 }) },
    ],
    ['a state only the backend sets', { state: 'INVALIDATED' }],
    ['an unknown state', { state: 'DONE' }],
    ['a missing attempt', { attempt: undefined }],
    ['no counts', { counts: null }],
  ])('refuse %s', async (_name, change) => {
    const permit = await ok<RunPermit>('startRun', run);
    expect(await code('recordRunSummary', summaryOf(permit, change))).toBe('VALIDATION_FAILED');
    expect(await states()).toEqual(['RUNNING']);
  });

  it('can fail without a package and be tried again', async () => {
    const permit = await ok<RunPermit>('startRun', run);
    await ok('recordRunSummary', summaryOf(permit, { ...failed, ...empty }));
    expect(await states()).toEqual(['FAILED']);
    expect(await code('authorizeDownload', packageOf(permit))).toBe('FORBIDDEN');
    expect(await code('continueRun', permit)).toBe('OK');
  });

  it('hold every limit, whatever the browser reports', async () => {
    const files = { ...content, includeAttachments: true, maxFileBytes: 50 * 1024 * 1024 };
    const MB = 1024 * 1024;
    const limits = LICENSED_LIMITS;
    const attempt = async (
      largest: number,
      filesIncluded: number,
      bytes: number,
      parts: number[],
    ) =>
      code(
        'recordRunSummary',
        summaryOf(await ok<RunPermit>('startRun', { ...run, content: files }), {
          counts: { ...counts, filesIncluded, bytes },
          largestFileBytes: largest,
          partSizes: parts,
        }),
      );
    const full = Array<number>(5).fill(limits.partBytes);
    expect(await attempt(50 * MB, 21, limits.maxTotalBytes, full)).toBe('OK');
    expect(await attempt(50 * MB, 21, limits.maxTotalBytes + 1, full)).toBe('LIMIT_REACHED');
    expect(await attempt(50 * MB + 1, 1, 50 * MB + 1, [51 * MB])).toBe('LIMIT_REACHED');
    expect(await attempt(1, limits.maxFiles + 1, 5001, [6000])).toBe('LIMIT_REACHED');
    expect(await attempt(1, 1, 1, [limits.partBytes + 1])).toBe('LIMIT_REACHED');
    expect(await attempt(1, 1, 1, Array<number>(21).fill(10))).toBe('LIMIT_REACHED');
  });
});

describe('downloads', () => {
  it('need a valid, current package of this run', async () => {
    const permit = await ok<RunPermit>('startRun', run);
    expect(await code('authorizeDownload', packageOf(permit))).toBe('FORBIDDEN');
    await ok('recordRunSummary', summaryOf(permit));
    expect(await ok('authorizeDownload', packageOf(permit))).toEqual({ revision: 1 });
    expect(await ok('authorizeDownload', packageOf(permit, null))).toEqual({ revision: 1 });
    expect(await code('authorizeDownload', packageOf(permit, 2))).toBe('VALIDATION_FAILED');
    expect(
      await code('authorizeDownload', { ...packageOf(permit), manifestSha256: 'b'.repeat(64) }),
    ).toBe('FORBIDDEN');
    expect(await code('authorizeDownload', packageOf(permit), ctx('bob'))).toBe('FORBIDDEN');
    now = new Date('2026-12-02T00:00:01Z');
    expect(await code('authorizeDownload', packageOf(permit))).toBe('FORBIDDEN');
  });

  it('stop as soon as a package is withdrawn, until it is rebuilt', async () => {
    const permit = await finished();
    const record = await ok<RunRecord>('withdrawPackage', packageOf(permit));
    expect(record.state).toBe('INVALIDATED');
    expect(record.revisions[0].status).toBe('withdrawn');
    expect(await code('withdrawPackage', packageOf(permit))).toBe('OK');
    expect(await code('authorizeDownload', packageOf(permit))).toBe('FORBIDDEN');
    const again = await ok<RunPermit>('continueRun', permit);
    await ok('recordRunSummary', summaryOf(again));
    expect(await code('authorizeDownload', packageOf(again))).toBe('OK');
  });

  it.each([
    ['fields that were blocked since', { blockedFieldIds: ['summary'] }, 'FORBIDDEN'],
    ['restricted content that is no longer allowed', { allowRestricted: false }, 'FORBIDDEN'],
    ['a smaller number of work items', { maxIssues: 4 }, 'LIMIT_REACHED'],
  ])('and every other step refuse %s', async (_name, change, expected) => {
    admin = true;
    const rules = {
      version: 0,
      allowRestricted: true,
      blockedFieldIds: [],
      maxIssues: 100,
      maxFileBytes: 1000,
      historyRetentionDays: 7,
    };
    await ok('savePolicy', rules);
    const extra = { restricted: { ...none, comments: true } };
    const permit = await finished(extra);
    const open = await ok<RunPermit>('startRun', { ...run, ...extra });
    await ok('savePolicy', { ...rules, ...change, version: 1 });
    expect(await code('authorizeDownload', packageOf(permit))).toBe(expected);
    expect(await code('continueRun', permit)).toBe(expected);
    expect(await code('recordRunSummary', summaryOf(open))).toBe(expected);
  });

  it('refuse a package with files larger than the rules now allow', async () => {
    admin = true;
    const permit = await ok<RunPermit>('startRun', {
      ...run,
      content: { ...content, includeAttachments: true },
    });
    await ok(
      'recordRunSummary',
      summaryOf(permit, {
        counts: { ...counts, filesIncluded: 1, bytes: 900 },
        largestFileBytes: 900,
      }),
    );
    expect(await code('authorizeDownload', packageOf(permit))).toBe('OK');
    await ok('savePolicy', {
      version: 0,
      allowRestricted: false,
      blockedFieldIds: [],
      maxIssues: 100,
      maxFileBytes: 899,
      historyRetentionDays: 7,
    });
    expect(await code('authorizeDownload', packageOf(permit))).toBe('LIMIT_REACHED');
  });

  it('follow the subscription at every step', async () => {
    const lapsed = ctx('alice', {
      license: { active: false, subscriptionEndDate: '2026-11-01T00:00:00Z' },
    });
    const large = { requested: 20 };
    const big = { counts: { ...counts, issuesRequested: 20, issuesIncluded: 20 } };
    const permit = await ok<RunPermit>('startRun', { ...run, ...large });
    expect(await code('recordRunSummary', summaryOf(permit, big), lapsed)).toBe(
      'ENTITLEMENT_REQUIRED',
    );
    await ok('recordRunSummary', summaryOf(permit, big));
    expect(await code('authorizeDownload', packageOf(permit), lapsed)).toBe('ENTITLEMENT_REQUIRED');
    expect(await code('continueRun', permit, lapsed)).toBe('ENTITLEMENT_REQUIRED');
    expect(await code('startRun', { ...run, ...large }, lapsed)).toBe('ENTITLEMENT_REQUIRED');
    // What was kept stays readable and can be deleted, and small exports still work.
    expect(await ok('listRuns', undefined, lapsed)).toHaveLength(1);
    expect(await code('startRun', run, lapsed)).toBe('OK');
    expect(await code('deleteMyData', undefined, lapsed)).toBe('OK');
    // A plan sent by the browser changes nothing.
    expect(
      await code(
        'startRun',
        { ...run, ...large, license: { active: true }, plan: 'active' },
        lapsed,
      ),
    ).toBe('ENTITLEMENT_REQUIRED');
  });

  it('can be stopped for everybody in an emergency, without losing data', async () => {
    const permit = await finished();
    stopped = true;
    for (const [action, payload] of [
      ['startRun', run],
      ['continueRun', permit],
      ['authorizeDownload', packageOf(permit)],
    ] as const) {
      expect(await code(action, payload)).toBe('PROVIDER_UNAVAILABLE');
    }
    expect(await ok('listRuns', undefined)).toHaveLength(1);
    expect(await code('deleteMyData', undefined)).toBe('OK');
  });
});

describe('deleting data', () => {
  it('ends open runs and cannot be undone by them', async () => {
    const permit = await ok<RunPermit>('startRun', run);
    const done = await finished();
    now = new Date(now.getTime() + 1000);
    await ok('deleteMyData', undefined);
    expect(await code('recordRunSummary', summaryOf(permit))).toBe('FORBIDDEN');
    expect(await code('authorizeDownload', packageOf(done))).toBe('FORBIDDEN');
    expect(await code('continueRun', permit)).toBe('FORBIDDEN');
    expect([...store.data.keys()].every((key) => key.startsWith('erased#'))).toBe(true);
    now = new Date(now.getTime() + 1000);
    expect(await code('startRun', run)).toBe('OK');
  });

  it.each(['deleteMyData', 'purgeSiteData'] as const)(
    'wins against a write that was already under way (%s)',
    async (action) => {
      admin = true;
      const permit = await ok<RunPermit>('startRun', run);
      // Delete everything after the run was read and before it is written.
      const create = store.create.bind(store);
      store.create = async (key, value, ttl) => {
        store.create = create;
        now = new Date(now.getTime() + 1000);
        await ok(action, { confirm: 'DELETE' });
        return create(key, value, ttl);
      };
      expect(await code('recordRunSummary', summaryOf(permit))).toBe('CANCELLED');
      expect(stored('run#')).toEqual([]);
      const set = store.set.bind(store);
      store.set = async (key, value, ttl) => {
        store.set = set;
        now = new Date(now.getTime() + 1000);
        await ok(action, { confirm: 'DELETE' });
        return set(key, value, ttl);
      };
      expect(await code('savePreset', { name: 'late', scope: null, content })).toBe('CANCELLED');
      expect(stored('preset#')).toEqual([]);
    },
  );
});

describe('review records', () => {
  const bob = ctx('bob');
  it('binds a code to the site even if storage is shared', async () => {
    const permit = await finished();
    const link = await ok<{ code: string }>('shareRun', permit);
    expect(await code('getSharedRun', link, ctx('bob', { cloudId: 'other' }))).toBe('FORBIDDEN');
  });

  it('rejects a conflicting start request replay', async () => {
    const request = { ...run };
    await ok('startRun', request);
    expect(await code('startRun', { ...request, title: 'Different' })).toBe('VALIDATION_FAILED');
  });

  it('show one export to a person with its code, and nothing else', async () => {
    const permit = await finished();
    await finished({ title: 'OTHER' });
    const { code: key } = await ok<{ code: string }>('shareRun', permit);
    const record = await ok<ReviewRecord>('getSharedRun', { code: ` ${key.toUpperCase()} ` }, bob);
    expect(record).toMatchObject({ title: 'March', state: 'COMPLETE' });
    expect(record.revisions[0].manifestSha256).toBe(sha);
    expect(Object.keys(record).sort()).toEqual([
      'restrictedApproved',
      'revisions',
      'sharedUntil',
      'startedAt',
      'state',
      'title',
    ]);
    // The code itself is never stored, and a reviewer gains no other right.
    expect(JSON.stringify([...store.data])).not.toContain(key);
    expect(await ok('listRuns', undefined, bob)).toEqual([]);
    for (const [action, payload] of [
      ['authorizeDownload', packageOf(permit)],
      ['continueRun', permit],
      ['unshareRun', permit],
    ] as const) {
      expect(await code(action, payload, bob)).toBe('FORBIDDEN');
    }
  });

  it('end when sharing stops, a new code is made, time passes or data is deleted', async () => {
    const permit = await finished();
    const share = async () => (await ok<{ code: string }>('shareRun', permit)).code;
    const open = (key: string) => code('getSharedRun', { code: key }, bob);
    const first = await share();
    const second = await share();
    expect([await open(first), await open(second)]).toEqual(['FORBIDDEN', 'OK']);
    await ok('unshareRun', permit);
    expect(await open(second)).toBe('FORBIDDEN');
    const third = await share();
    now = new Date('2027-01-01T00:00:00Z');
    expect(await open(third)).toBe('FORBIDDEN');
    expect((await ok<RunRecord[]>('listRuns', undefined))[0].sharedUntil).toBeNull();
    now = new Date('2026-12-02T00:00:00Z');
    const fourth = await share();
    await ok('deleteMyData', undefined);
    expect(await open(fourth)).toBe('FORBIDDEN');
    expect(stored('review#')).toEqual([]);
    expect(await open('guess')).toBe('VALIDATION_FAILED');
  });

  it('stay closed even if the old link could not be removed', async () => {
    const permit = await finished();
    const { code: key } = await ok<{ code: string }>('shareRun', permit);
    const links = [...store.data].filter(([name]) => name.startsWith('review#'));
    await ok('unshareRun', permit);
    for (const [name, value] of links) store.data.set(name, value);
    expect(await code('getSharedRun', { code: key }, bob)).toBe('FORBIDDEN');
  });

  it('exist only for exports with a package', async () => {
    const permit = await ok<RunPermit>('startRun', run);
    expect(await code('shareRun', permit)).toBe('VALIDATION_FAILED');
  });
});

describe('usage report', () => {
  it('gives administrators totals without people or titles', async () => {
    expect(await code('getUsage', undefined)).toBe('FORBIDDEN');
    const permit = await finished({ title: 'PRIVATE-TITLE' });
    await ok('authorizeDownload', packageOf(permit));
    await ok('startRun', run, ctx('bob'));
    admin = true;
    const report = await ok<UsageReport>('getUsage', undefined);
    expect(report).toMatchObject({
      runs: 2,
      byState: { COMPLETE: 1, RUNNING: 1 },
      packages: 1,
      downloads: 1,
      diagnostics: { throttled: 1, retries: 2, outages: 0 },
      truncated: false,
    });
    expect(JSON.stringify(report)).not.toMatch(/PRIVATE|[0-9a-f]{40}/);
    expect(logs.find((entry) => entry.event === 'run')).toMatchObject({
      state: 'COMPLETE',
      plan: 'active',
      retries: 2,
    });
    expect(JSON.stringify(logs)).not.toContain('PRIVATE');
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
    [undefined, 'STAGING', undefined, 'unlicensed'],
    [undefined, 'UNKNOWN', 'active', 'unlicensed'],
    [{ active: false }, 'STAGING', 'active', 'unlicensed'],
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
    expect((await ok<RunPermit>('startRun', run, lapsed)).limits.maxIssues).toBe(10);
    expect(await ok('listPresets', undefined, lapsed)).toHaveLength(1);
    expect(await code('deleteMyData', undefined, lapsed)).toBe('OK');
  });
});
