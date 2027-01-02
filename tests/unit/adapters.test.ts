import { beforeEach, describe, expect, it, vi } from 'vitest';

const kvs = vi.hoisted(() => {
  const query = { limit: vi.fn(), where: vi.fn(), cursor: vi.fn(), getMany: vi.fn() };
  for (const name of ['limit', 'where', 'cursor'] as const) query[name].mockReturnValue(query);
  return { query, api: { get: vi.fn(), set: vi.fn(), batchDelete: vi.fn(), query: () => query } };
});
vi.mock('@forge/kvs', () => ({
  kvs: kvs.api,
  WhereConditions: { beginsWith: (value: string) => ({ beginsWith: value }) },
}));

import { forgeStore } from '../../src/storage/store';
import { fileMeta, JiraClient, sleepFor } from '../../static/app/src/adapter/jira';
import { pool } from '../../static/app/src/jobs/pool';
import { loadPreview } from '../../static/app/src/jobs/preview';
import { LICENSED_LIMITS } from '../../src/shared/limits';
import { FakeJira, manyIssues } from '../support/fakeJira';
import { client } from '../support/harness';

describe('Forge storage adapter', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    kvs.api.batchDelete.mockResolvedValue({ successfulKeys: [], failedKeys: [] });
    kvs.query.getMany.mockResolvedValue({ results: [{ key: 'a', value: 1 }], nextCursor: 'n' });
  });
  it('sets an expiry only when asked', async () => {
    await forgeStore.set('k', 1, 7);
    await forgeStore.set('k', 1);
    expect(kvs.api.set.mock.calls).toEqual([
      ['k', 1, { ttl: { value: 7, unit: 'DAYS' } }],
      ['k', 1, undefined],
    ]);
    await forgeStore.get('k');
    expect(kvs.api.get).toHaveBeenCalledWith('k');
  });
  it('creates a key only once, and tells a taken key from a failure', async () => {
    kvs.api.set.mockResolvedValueOnce(undefined);
    expect(await forgeStore.create('k', 1, 1)).toBe(true);
    expect(kvs.api.set).toHaveBeenCalledWith('k', 1, {
      ttl: { value: 1, unit: 'DAYS' },
      keyPolicy: 'FAIL_IF_EXISTS',
    });
    kvs.api.set.mockRejectedValue(new Error('refused'));
    kvs.api.get.mockResolvedValueOnce(0);
    expect(await forgeStore.create('k', 1, 1)).toBe(false);
    kvs.api.get.mockResolvedValueOnce(undefined);
    await expect(forgeStore.create('k', 1, 1)).rejects.toThrow('refused');
    kvs.api.set.mockReset();
  });
  it('deletes in transactions of 25 and notices failures', async () => {
    await forgeStore.deleteMany(Array.from({ length: 60 }, (_, i) => `k${i}`));
    expect(kvs.api.batchDelete.mock.calls.map(([items]) => (items as unknown[]).length)).toEqual([
      25, 25, 10,
    ]);
    kvs.api.batchDelete.mockResolvedValue({ successfulKeys: [], failedKeys: [{ key: 'x' }] });
    await expect(forgeStore.deleteMany(['x'])).rejects.toThrow('incomplete');
  });
  it('lists by prefix with a cursor', async () => {
    expect(await forgeStore.list('p#', 10, 'c')).toEqual({
      results: [{ key: 'a', value: 1 }],
      nextCursor: 'n',
    });
    expect(kvs.query.where).toHaveBeenCalledWith('key', { beginsWith: 'p#' });
    expect(kvs.query.cursor).toHaveBeenCalledWith('c');
    kvs.query.where.mockClear();
    await forgeStore.list('', 10);
    expect(kvs.query.where).not.toHaveBeenCalled();
  });
});

describe('Jira client', () => {
  it('shows Jira’s own explanation for a bad query', async () => {
    const jira = client(new FakeJira(manyIssues(1)));
    await expect(jira.searchIds('oops', 10)).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
      message: expect.stringContaining('JQL') as string,
    });
  });
  it('handles error bodies that are not JSON', async () => {
    const jira = new JiraClient({
      request: () => Promise.resolve(new Response('<html>', { status: 404 })),
    });
    await expect(jira.listFields()).rejects.toMatchObject({
      message: expect.stringContaining('could not find') as string,
    });
  });
  it('understands Retry-After dates', async () => {
    const waits: number[] = [];
    const fake = new FakeJira(manyIssues(1));
    fake.fault = (_c, n) =>
      n === 1
        ? { status: 503, headers: { 'retry-after': new Date(Date.now() + 5000).toUTCString() } }
        : undefined;
    await client(fake, waits).listFields();
    expect(waits[0]).toBeGreaterThan(2500);
    expect(waits[0]).toBeLessThanOrEqual(5000);
  });
  it('refuses identifiers that could change the request path', async () => {
    const fake = new FakeJira([]);
    await expect(client(fake).file('1/../../x')).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
    });
    await expect(client(fake).comments('1?x', false)).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
    });
    expect(fake.calls).toHaveLength(0);
  });
  it('searches filters and hides unsupported fields', async () => {
    const jira = client(new FakeJira([]));
    expect(await jira.searchFilters('deliv')).toEqual([
      { id: '10001', name: 'Client delivery', jql: 'project = DEMO' },
    ]);
    expect((await jira.listFields()).map((field) => field.id)).not.toContain('attachment');
  });
  it('stops waiting at once when cancelled, even though the bridge cannot abort', async () => {
    const controller = new AbortController();
    const jira = new JiraClient({ request: () => new Promise(() => undefined) });
    const call = jira.listFields(controller.signal);
    controller.abort();
    await expect(call).rejects.toMatchObject({ code: 'CANCELLED' });
    await expect(sleepFor(10_000, controller.signal)).rejects.toMatchObject({ code: 'CANCELLED' });
  });
  it('flags searches Jira reports as incomplete, and repeated pages', async () => {
    const page = (body: object) =>
      new JiraClient({ request: () => Promise.resolve(Response.json(body)) });
    expect(
      (await page({ issues: [{ id: '1' }], isLast: true, warnings: [{}] }).searchIds('x', 5))
        .warnings,
    ).toHaveLength(1);
    expect(
      (await page({ issues: [{ id: '1' }], nextPageToken: 't' }).searchIds('x', 5)).warnings,
    ).toEqual([
      'The search result changed while it was read, so it may be incomplete.',
      'Jira returned the same page twice, so the search may be incomplete.',
    ]);
    expect(
      (await page({ issues: [{ id: '1' }], isLast: false }).searchIds('x', 5)).warnings,
    ).toHaveLength(1);
  });

  /** Answers each request with the next of the given pages, repeating the last. */
  const answers = (...pages: unknown[]) => {
    let calls = 0;
    const jira = new JiraClient({
      request: () => Promise.resolve(Response.json(pages[Math.min(calls++, pages.length - 1)])),
      sleep: () => Promise.resolve(),
    });
    return { jira, count: () => calls };
  };
  const comment = (id: number) => ({ id: String(id) });

  it('reads comments again when their list changes between pages', async () => {
    const { jira, count } = answers(
      { comments: [comment(1), comment(2)], total: 3 },
      { comments: [comment(3)], total: 4 },
      { comments: [comment(1), comment(3)], total: 2 },
    );
    expect((await jira.comments('1', false)).map(({ id }) => id)).toEqual(['1', '3']);
    expect(count()).toBe(3);
  });

  it.each([
    ['the same page again and again', { comments: [comment(1)], total: 2 }],
    ['one comment twice', { comments: [comment(1), comment(1)], total: 2 }],
    ['fewer than announced', { comments: [], total: 2 }],
    ['more than announced', { comments: [comment(1), comment(2)], total: 1 }],
    ['no list', { total: 0 }],
    ['no total', { comments: [] }],
    ['a comment without an ID', { comments: [{}], total: 1 }],
    ['something else entirely', [1]],
    ['nothing', null],
  ])('never takes incomplete comments for complete: %s', async (_name, page) => {
    const { jira, count } = answers(page);
    await expect(jira.comments('1', false)).rejects.toMatchObject({ code: 'PROVIDER_UNAVAILABLE' });
    expect(count()).toBeLessThanOrEqual(6);
  });

  it('refuses answers it cannot understand', async () => {
    const calls: ((jira: JiraClient) => Promise<unknown>)[] = [
      (jira) => jira.listFields(),
      (jira) => jira.searchFilters(''),
      (jira) => jira.searchIds('x', 5),
      (jira) => jira.bulkFetch(['1'], []),
      (jira) => jira.commentsById(['1']),
    ];
    for (const ask of calls) {
      for (const body of ['<html>', '{}', 'null', '{"issues":[{"id":"x"}],"values":[{}]}']) {
        const jira = new JiraClient({ request: () => Promise.resolve(new Response(body)) });
        await expect(ask(jira)).rejects.toMatchObject({ code: 'PROVIDER_UNAVAILABLE' });
      }
    }
  });

  it('gives up after a bounded number of tries and counts what happened', async () => {
    for (const [fault, diagnostics] of [
      ['network', { throttled: 0, retries: 4, outages: 1 }],
      [{ status: 503 }, { throttled: 0, retries: 4, outages: 1 }],
      [
        { status: 429, headers: { 'retry-after': '1' } },
        { throttled: 5, retries: 4, outages: 0 },
      ],
    ] as const) {
      const fake = new FakeJira([]);
      fake.fault = () => fault;
      const jira = client(fake);
      await expect(jira.listFields()).rejects.toBeDefined();
      expect(fake.calls).toHaveLength(5);
      expect(jira.diagnostics).toEqual(diagnostics);
    }
    // Answers that will not change are never asked for twice.
    for (const status of [400, 401, 403, 404, 410]) {
      const fake = new FakeJira([]);
      fake.fault = () => ({ status });
      await expect(client(fake).listFields()).rejects.toBeDefined();
      expect(fake.calls).toHaveLength(1);
    }
  });

  it('ends a request that never answers', async () => {
    vi.useFakeTimers();
    try {
      const jira = new JiraClient({
        request: () => new Promise(() => undefined),
        sleep: () => Promise.resolve(),
      });
      const call = expect(jira.listFields()).rejects.toMatchObject({
        code: 'PROVIDER_UNAVAILABLE',
      });
      await vi.advanceTimersByTimeAsync(301_000);
      await call;
    } finally {
      vi.useRealTimers();
    }
  });

  it('treats damaged file details as an error, not as a missing file', () => {
    expect(fileMeta(undefined)).toEqual([]);
    const good = { id: '1', filename: 'a', size: 1 };
    for (const bad of [
      {},
      'x',
      [null],
      [{ ...good, id: 1 }],
      [{ ...good, size: -1 }],
      [{ id: '1' }],
    ]) {
      expect(() => fileMeta(bad)).toThrow();
    }
  });
});

describe('preview', () => {
  const jql = { type: 'jql', jql: 'project = DEMO' } as const;
  it('fails visibly when Jira cannot return some items', async () => {
    const fake = new FakeJira(manyIssues(2));
    fake.fault = (call) =>
      call.path.endsWith('bulkfetch')
        ? {
            status: 200,
            body: new TextEncoder().encode('{"issues":[],"issueErrors":[{"id":"1"}]}'),
          }
        : undefined;
    await expect(loadPreview(client(fake), jql, LICENSED_LIMITS)).rejects.toMatchObject({
      code: 'PROVIDER_UNAVAILABLE',
    });
  });
  it('works without the estimate, and uses a filter by ID', async () => {
    const fake = new FakeJira(manyIssues(2));
    fake.fault = (call) => (call.path.endsWith('approximate-count') ? { status: 400 } : undefined);
    const preview = await loadPreview(
      client(fake),
      { type: 'filter', filterId: '10001', filterName: 'x' },
      LICENSED_LIMITS,
    );
    expect(preview).toMatchObject({ approximateTotal: null, limitReached: false });
    expect(fake.calls.find((call) => call.path.endsWith('/search/jql'))?.body?.jql).toBe(
      'filter = 10001',
    );
  });
  it('needs at least one key', async () => {
    await expect(
      loadPreview(client(new FakeJira([])), { type: 'keys', keys: [] }, LICENSED_LIMITS),
    ).rejects.toMatchObject({ field: 'scope' });
  });
});

it('pool respects its limit and waits for running tasks before failing', async () => {
  let active = 0;
  let peak = 0;
  const done: number[] = [];
  const work = pool([1, 2, 3, 4, 5, 6], 2, async (item) => {
    peak = Math.max(peak, ++active);
    await new Promise((resolve) => setTimeout(resolve, item));
    active -= 1;
    if (item === 3) throw new Error('boom');
    done.push(item);
  });
  await expect(work).rejects.toThrow('boom');
  expect(peak).toBe(2);
  expect(active).toBe(0);
  expect(done).not.toContain(6);
});
