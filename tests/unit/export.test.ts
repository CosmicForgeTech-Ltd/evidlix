import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { inlineDigester } from '../../static/app/src/export/digest';
import { buildPackage } from '../../static/app/src/export/package';
import { bytesOf, doc, FakeJira, manyIssues, type FakeIssue } from '../support/fakeJira';
import { client, exportAll, NOW, open, prepare } from '../support/harness';

const issue = (n: number, extra: Partial<FakeIssue> = {}): FakeIssue => ({
  id: String(1000 + n),
  key: `DEMO-${n}`,
  fields: { summary: `Item ${n}`, description: doc(`Body ${n}`), status: { name: 'Done' } },
  ...extra,
});
const reasons = (items: { reason?: string }[]) => items.map((item) => item.reason).filter(Boolean);

describe('a clean export', () => {
  it('delivers every approved item and accounts for each one', async () => {
    const fake = new FakeJira([
      issue(2, {
        comments: [
          { id: '22', body: doc('second'), created: '2026-11-03T10:00:00.000+0000' },
          { id: '21', body: doc('first'), created: '2026-11-02T10:00:00.000+0000' },
        ],
        files: [
          { id: '31', filename: 'plan.pdf', bytes: bytesOf('one') },
          { id: '32', filename: 'plan.pdf', bytes: bytesOf('two') },
        ],
      }),
      issue(10),
      issue(1),
    ]);
    const { pkg, manifest, files, text } = await exportAll(fake);

    expect(pkg.state).toBe('COMPLETE');
    expect(pkg.counts).toEqual({
      issuesRequested: 3,
      issuesIncluded: 3,
      commentsIncluded: 2,
      filesIncluded: 2,
      bytes: 6,
      omitted: 0,
      failed: 0,
    });
    expect([...files.keys()].sort()).toEqual([
      'SHA256SUMS',
      'attachments/DEMO-2/31-plan.pdf',
      'attachments/DEMO-2/32-plan.pdf',
      'index.html',
      'issues/DEMO-1.html',
      'issues/DEMO-10.html',
      'issues/DEMO-2.html',
      'manifest.json',
      'summary.csv',
    ]);
    // Same file name, different content: both survive untouched.
    expect(text('attachments/DEMO-2/31-plan.pdf')).toBe('one');
    expect(text('attachments/DEMO-2/32-plan.pdf')).toBe('two');
    // Key order is numeric and comments are chronological.
    expect(text('summary.csv').match(/DEMO-\d+/g)).toEqual(['DEMO-1', 'DEMO-2', 'DEMO-10']);
    const page = text('issues/DEMO-2.html');
    expect(page.indexOf('first')).toBeLessThan(page.indexOf('second'));
    expect(manifest.items.every((item) => item.status === 'COMPLETE')).toBe(true);
  });

  it('writes checksums that match an independent calculation', async () => {
    const { files, text, manifest, pkg } = await exportAll(new FakeJira(manyIssues(5)));
    const sha = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');
    const sums = text('SHA256SUMS')
      .trim()
      .split('\n')
      .map((line) => line.split('  '));
    expect(new Set(sums.map(([, path]) => path))).toEqual(
      new Set([...files.keys()].filter((path) => path !== 'SHA256SUMS')),
    );
    for (const [hash, path] of sums) expect(sha(files.get(path)!)).toBe(hash);
    for (const entry of [...manifest.documents, ...manifest.items.filter((i) => i.sha256)]) {
      expect(sha(files.get(entry.path!)!)).toBe(entry.sha256);
      expect(files.get(entry.path!)!.length).toBe(entry.bytes);
    }
    expect(pkg.manifestSha256).toBe(sha(files.get('manifest.json')!));
  });

  it('opens with standard tools and produces identical bytes for identical input', async () => {
    const build = () => exportAll(new FakeJira(manyIssues(3)), { title: 'Übergabe №1' });
    const [first, second] = [await build(), await build()];
    const a = Buffer.from(await first.pkg.parts[0].blob.arrayBuffer());
    expect(a.equals(Buffer.from(await second.pkg.parts[0].blob.arrayBuffer()))).toBe(true);

    const dir = mkdtempSync(join(tmpdir(), 'evidlix-'));
    try {
      writeFileSync(join(dir, 'a.zip'), a);
      const out = execFileSync(
        'python3',
        [
          '-I',
          '-c',
          'import sys,zipfile\nz=zipfile.ZipFile(sys.argv[1])\nassert z.testzip() is None\nz.extractall(sys.argv[2])\nprint(z.namelist()[0].split("/")[0])',
          join(dir, 'a.zip'),
          dir,
        ],
        { encoding: 'utf8' },
      ).trim();
      execFileSync('sha256sum', ['-c', '--strict', 'SHA256SUMS'], { cwd: join(dir, out) });
    } finally {
      rmSync(dir, { recursive: true });
    }
  });

  it('exports nothing that was not selected', async () => {
    const fake = new FakeJira([
      issue(1, {
        fields: {
          summary: 'SECRET-SUMMARY',
          description: doc('SECRET-BODY'),
          status: { name: 'S' },
        },
        comments: [{ id: '5', body: doc('SECRET-COMMENT') }],
        files: [{ id: '6', filename: 'SECRET-FILE.txt', bytes: bytesOf('SECRET-DATA') }],
      }),
    ]);
    const { everything, pkg } = await exportAll(fake, {
      content: { fields: ['status'], includeComments: false, includeAttachments: false },
    });
    expect(everything()).not.toContain('SECRET');
    expect(pkg.state).toBe('COMPLETE');
    expect(fake.calls.some((call) => call.path.includes('/comment'))).toBe(false);
  });
});

describe('restricted content', () => {
  const leaky = () =>
    new FakeJira([
      issue(1, {
        comments: [
          { id: '1', body: doc('PUBLIC-NOTE') },
          { id: '2', body: doc('LEAK-role'), visibility: { type: 'role', value: 'LEAK-admins' } },
          {
            id: '3',
            jsdPublic: false,
            body: {
              type: 'doc',
              content: [
                {
                  type: 'mediaSingle',
                  content: [
                    {
                      type: 'media',
                      attrs: { type: 'file', id: 'uuid', alt: 'LEAK-internal.pdf' },
                    },
                  ],
                },
              ],
            },
            renderedBody: '<a href="/rest/api/3/attachment/content/72">x</a>',
          },
        ],
        files: [
          { id: '71', filename: 'public.pdf', bytes: bytesOf('PUBLIC-DATA') },
          { id: '72', filename: 'LEAK-internal.pdf', bytes: bytesOf('LEAK-DATA') },
        ],
      }),
      issue(2, { fields: { summary: 'LEAK-secured' }, security: { id: '9', name: 'LEAK-level' } }),
      issue(3, { onlyFor: ['bob'], fields: { summary: 'LEAK-hidden' } }),
    ]);

  it('withholds it by default, explains why, and leaks nothing', async () => {
    const fake = leaky();
    const { everything, manifest, pkg } = await exportAll(fake);
    expect(everything()).not.toContain('LEAK');
    expect(everything()).toContain('PUBLIC-NOTE');
    expect(everything()).toContain('PUBLIC-DATA');
    expect(reasons(manifest.items).sort()).toEqual([
      'INTERNAL_COMMENT',
      'RESTRICTED_COMMENT',
      'RESTRICTED_FILE',
      'SECURED_ISSUE',
    ]);
    // Withheld files are never even downloaded, and withheld keys are not named.
    expect(fake.calls.some((call) => call.path.includes('/content/72'))).toBe(false);
    expect(JSON.stringify(manifest)).not.toContain('DEMO-2');
    expect(pkg.state).toBe('COMPLETE');
    // The preparer still gets the details, in a separate file.
    expect(await pkg.internalReport.text()).toContain('LEAK-internal.pdf');
  });

  it('includes each kind only with its own approval', async () => {
    const comments = await exportAll(leaky(), { restricted: { comments: true } });
    expect(comments.text('issues/DEMO-1.html')).toContain('LEAK-role');
    expect(comments.text('issues/DEMO-1.html')).toContain('Restricted in Jira');
    expect(comments.everything()).not.toContain('LEAK-DATA');
    expect(comments.everything()).not.toContain('LEAK-secured');

    const files = await exportAll(leaky(), { restricted: { attachments: true } });
    expect(files.everything()).toContain('LEAK-DATA');
    expect(files.everything()).not.toContain('LEAK-role');

    const issues = await exportAll(leaky(), { restricted: { issues: true } });
    expect(issues.everything()).toContain('LEAK-secured');
    expect(issues.everything()).not.toContain('LEAK-hidden');
  });

  it('withholds files when a restricted comment embeds something it cannot identify', async () => {
    const fake = new FakeJira([
      issue(1, {
        comments: [
          {
            id: '1',
            jsdPublic: false,
            body: { type: 'doc', content: [{ type: 'media', attrs: { type: 'file', id: 'u' } }] },
          },
          { id: '2', body: doc('x'), renderedBody: '/rest/api/3/attachment/content/82' },
        ],
        files: [
          { id: '81', filename: 'maybe.pdf', bytes: bytesOf('UNSURE') },
          { id: '82', filename: 'known.pdf', bytes: bytesOf('KNOWN') },
        ],
      }),
    ]);
    const { everything, pkg, manifest } = await exportAll(fake);
    expect(everything()).not.toContain('UNSURE');
    expect(everything()).toContain('KNOWN');
    expect(reasons(manifest.items)).toContain('RESTRICTION_UNCERTAIN');
    expect(pkg.state).toBe('PARTIAL');
  });

  it('treats comments without a public marker as restricted', async () => {
    const fake = new FakeJira([
      issue(1, { comments: [{ id: '1', body: doc('UNMARKED'), jsdPublic: undefined }] }),
    ]);
    const { everything, pkg } = await exportAll(fake);
    expect(everything()).not.toContain('UNMARKED');
    expect(pkg.state).toBe('PARTIAL');
  });

  it('withholds files when comments cannot be read', async () => {
    const fake = new FakeJira([
      issue(1, { files: [{ id: '5', filename: 'a.txt', bytes: bytesOf('BYTES') }] }),
    ]);
    fake.fault = (call) => (call.path.includes('/comment') ? { status: 403 } : undefined);
    const { everything, pkg, manifest } = await exportAll(fake);
    expect(everything()).not.toContain('BYTES');
    expect(reasons(manifest.items).sort()).toEqual([
      'COMMENTS_UNAVAILABLE',
      'RESTRICTION_UNCERTAIN',
    ]);
    expect(pkg.state).toBe('PARTIAL');
  });
});

describe('changes while the export runs', () => {
  it('removes a work item whose access is revoked after it was read', async () => {
    const fake = new FakeJira([issue(1), issue(2, { fields: { summary: 'TAKEN-AWAY' } })]);
    const { plan, run } = await prepare(fake);
    let reads = 0;
    fake.before = (call) => {
      if (call.path.endsWith('/bulkfetch') && ++reads === 2) fake.issues[1].onlyFor = ['bob'];
    };
    await run.run();
    const pkg = await buildPackage(plan, run.issues, inlineDigester, NOW);
    const { everything, manifest } = await open(pkg);
    expect(everything()).not.toContain('TAKEN-AWAY');
    expect(reasons(manifest.items)).toEqual(['ACCESS_REVOKED']);
    expect(pkg.state).toBe('PARTIAL');
  });

  it('reads an item again when a comment becomes restricted meanwhile', async () => {
    const fake = new FakeJira([issue(1, { comments: [{ id: '1', body: doc('NOW-PRIVATE') }] })]);
    const { plan, run } = await prepare(fake);
    let reads = 0;
    fake.before = (call) => {
      if (call.path.endsWith('/bulkfetch') && ++reads === 2) {
        fake.issues[0].comments![0].visibility = { type: 'role', value: 'Team' };
        fake.issues[0].updated = '2026-11-09T09:00:00.000+0000';
      }
    };
    await run.run();
    const { everything } = await open(await buildPackage(plan, run.issues, inlineDigester, NOW));
    expect(everything()).not.toContain('NOW-PRIVATE');
  });

  it('gives up visibly on an item that never stops changing', async () => {
    const fake = new FakeJira([issue(1), issue(2)]);
    const { plan, run } = await prepare(fake);
    let tick = 0;
    fake.before = () => {
      fake.issues[0].updated = `2026-11-09T09:00:00.${String(++tick).padStart(3, '0')}+0000`;
    };
    await run.run();
    const pkg = await buildPackage(plan, run.issues, inlineDigester, NOW);
    expect(pkg.ledger.find((item) => item.issueKey === 'DEMO-1')?.reason).toBe(
      'CHANGED_DURING_EXPORT',
    );
    expect(pkg.state).toBe('PARTIAL');
  });

  it('reports files deleted or added after the review', async () => {
    const fake = new FakeJira([
      issue(1, {
        files: [
          { id: '1', filename: 'kept.txt', bytes: bytesOf('KEPT') },
          { id: '2', filename: 'gone.txt', bytes: bytesOf('GONE') },
        ],
      }),
    ]);
    const { plan, run } = await prepare(fake);
    fake.issues[0].files = [
      fake.issues[0].files![0],
      { id: '3', filename: 'new.txt', bytes: bytesOf('UNREVIEWED') },
    ];
    await run.run();
    const pkg = await buildPackage(plan, run.issues, inlineDigester, NOW);
    const { everything, manifest } = await open(pkg);
    expect(reasons(manifest.items).sort()).toEqual(['ADDED_AFTER_REVIEW', 'REMOVED_FROM_JIRA']);
    expect(everything()).not.toContain('UNREVIEWED');
    expect(pkg.state).toBe('PARTIAL');
  });
});

describe('failures', () => {
  it('never presents a damaged or missing file as delivered', async () => {
    const fake = new FakeJira([
      issue(1, {
        files: [
          { id: '1', filename: 'short.bin', bytes: bytesOf('abc'), reportedSize: 10 },
          { id: '2', filename: 'ok.bin', bytes: bytesOf('fine') },
          { id: '3', filename: 'broken.bin', bytes: bytesOf('x') },
        ],
      }),
    ]);
    fake.fault = (call) => (call.path.includes('/content/3') ? { status: 500 } : undefined);
    const { pkg, manifest, files } = await exportAll(fake);
    expect(pkg.state).toBe('PARTIAL');
    expect(reasons(manifest.items).sort()).toEqual(['DOWNLOAD_FAILED', 'SIZE_MISMATCH']);
    expect([...files.keys()].filter((path) => path.startsWith('attachments/'))).toEqual([
      'attachments/DEMO-1/2-ok.bin',
    ]);
    expect(pkg.counts.failed).toBe(2);
  });

  it('retries only what failed when resumed', async () => {
    const fake = new FakeJira(manyIssues(4));
    const { plan, run } = await prepare(fake);
    fake.fault = (call) => (call.path.includes('/content/900002') ? { status: 500 } : undefined);
    await run.run();
    expect(run.hasRetryableFailures).toBe(true);
    fake.fault = null;
    fake.calls = [];
    await run.run();
    expect(run.hasRetryableFailures).toBe(false);
    expect(fake.calls.filter((call) => call.path.includes('/content/'))).toHaveLength(1);
    expect((await buildPackage(plan, run.issues, inlineDigester, NOW)).state).toBe('COMPLETE');
  });

  it('pauses when the session ends and resumes after signing in', async () => {
    const fake = new FakeJira(manyIssues(6));
    const { plan, run } = await prepare(fake);
    fake.fault = (call) => (call.path.includes('/content/900003') ? { status: 401 } : undefined);
    await expect(run.run()).rejects.toMatchObject({ code: 'AUTH_REQUIRED' });
    fake.fault = null;
    await run.run();
    expect((await buildPackage(plan, run.issues, inlineDigester, NOW)).state).toBe('COMPLETE');
  });

  it('marks a cancelled export as partial and lists what was not processed', async () => {
    const fake = new FakeJira(manyIssues(120));
    const { plan, run } = await prepare(fake);
    const controller = new AbortController();
    fake.before = (call) => {
      if (
        call.path.includes('/comment') &&
        fake.calls.filter((c) => c.path.includes('/comment')).length === 30
      ) {
        controller.abort();
      }
    };
    await expect(run.run(controller.signal)).rejects.toMatchObject({ code: 'CANCELLED' });
    const pkg = await buildPackage(plan, run.issues, inlineDigester, NOW);
    expect(pkg.state).toBe('PARTIAL');
    expect(pkg.counts.issuesRequested).toBe(120);
    expect(pkg.counts.issuesIncluded).toBeLessThan(120);
    const { manifest } = await open(pkg);
    expect(manifest.items.filter((item) => item.type === 'issue')).toHaveLength(120);
    expect(reasons(manifest.items)).toContain('CANCELLED');

    fake.before = null;
    await run.run();
    expect((await buildPackage(plan, run.issues, inlineDigester, NOW)).state).toBe('COMPLETE');
  });

  it('checks access again before packaging what was collected so far', async () => {
    const fake = new FakeJira(manyIssues(3));
    const { plan, run } = await prepare(fake);
    await run.run();
    fake.issues[0].onlyFor = ['someone-else'];
    fake.issues[1].updated = '2026-12-02T09:00:00.000+0000';
    fake.calls = [];
    await run.recheckCollected();
    expect(fake.calls.map((call) => call.path)).toEqual(['/rest/api/3/issue/bulkfetch']);

    const pkg = await buildPackage(plan, run.issues, inlineDigester, NOW);
    const { files } = await open(pkg);
    expect(pkg.state).toBe('PARTIAL');
    expect([...files.keys()].filter((path) => path.startsWith('issues/'))).toEqual([
      'issues/DEMO-3.html',
    ]);
  });

  it('fails outright when no work item could be delivered', async () => {
    const { pkg } = await exportAll(new FakeJira([issue(1, { security: { id: '1', name: 'x' } })]));
    expect(pkg.state).toBe('FAILED');
  });
});

describe('selection and bounds', () => {
  const files = [
    { id: '1', filename: 'a.PDF', bytes: bytesOf('12345') },
    { id: '2', filename: 'b.exe', bytes: bytesOf('1') },
    { id: '3', filename: 'big.pdf', bytes: bytesOf('1234567890') },
    { id: '4', filename: 'c.pdf', bytes: bytesOf('12') },
  ];

  it('applies type, size and manual exclusions', async () => {
    const { pkg } = await exportAll(new FakeJira([issue(1, { files }), issue(2)]), {
      content: { attachmentExtensions: ['pdf'], maxFileBytes: 9 },
      excludedFiles: ['4'],
      excludedIssues: ['1002'],
    });
    const byId = Object.fromEntries<unknown>(
      pkg.ledger.map((item) => [String(item.id), item.reason]),
    );
    expect(byId).toMatchObject({
      1: null,
      2: 'TYPE_NOT_ALLOWED',
      3: 'FILE_TOO_LARGE',
      4: 'USER_EXCLUDED',
      1002: 'USER_EXCLUDED',
    });
    expect(pkg.state).toBe('COMPLETE');
  });

  it('reports files beyond the total limits instead of dropping them', async () => {
    const byCount = await exportAll(new FakeJira([issue(1, { files })]), {
      limits: { maxFiles: 2 },
    });
    expect(byCount.pkg.counts.filesIncluded).toBe(2);
    expect(reasons(byCount.manifest.items)).toEqual(['FILE_LIMIT_REACHED', 'FILE_LIMIT_REACHED']);
    expect(byCount.pkg.state).toBe('PARTIAL');
    const byBytes = await exportAll(new FakeJira([issue(1, { files })]), {
      limits: { maxTotalBytes: 8 },
    });
    expect(byBytes.pkg.counts.bytes).toBe(8);
  });

  it('marks the result partial when more items matched than allowed', async () => {
    const { pkg, text } = await exportAll(new FakeJira(manyIssues(12)), {
      limits: { maxIssues: 10 },
    });
    expect(pkg.counts.issuesIncluded).toBe(10);
    expect(pkg.state).toBe('PARTIAL');
    expect(text('index.html')).toContain('More work items matched');
  });

  it('splits large packages into parts that verify together', async () => {
    const {
      pkg,
      files: extracted,
      manifest,
      text,
    } = await exportAll(new FakeJira(manyIssues(10, 100)), { limits: { partBytes: 250 } });
    expect(pkg.parts).toHaveLength(5);
    expect(manifest.parts).toBe(5);
    expect(pkg.parts[0].name).toBe('evidlix-march-handover-part-1-of-5.zip');
    expect(text('SHA256SUMS').trim().split('\n')).toHaveLength(extracted.size - 1);
  });

  it('reports requested keys that Jira does not return, and follows moved items', async () => {
    const fake = new FakeJira([
      issue(1, { formerKeys: ['OLD-7'] }),
      issue(2, { onlyFor: ['bob'] }),
    ]);
    const { pkg, manifest } = await exportAll(fake, {
      scope: { type: 'keys', keys: ['OLD-7', 'DEMO-2', 'DEMO-99'] },
    });
    expect(pkg.counts).toMatchObject({ issuesRequested: 3, issuesIncluded: 1, omitted: 2 });
    expect(reasons(manifest.items)).toEqual(['NOT_ACCESSIBLE', 'NOT_ACCESSIBLE']);
    expect(pkg.state).toBe('PARTIAL');
    // Hidden and non-existent items must be indistinguishable to the recipient.
    expect(JSON.stringify(manifest)).not.toMatch(/DEMO-2|DEMO-99/);
  });

  it('follows search and comment pages without losing or repeating items', async () => {
    const fake = new FakeJira([
      issue(1, {
        comments: Array.from({ length: 230 }, (_, i) => ({
          id: String(i + 1),
          body: doc(`c${i}`),
        })),
      }),
      ...manyIssues(250).slice(1),
    ]);
    fake.searchPageSize = 37;
    const { pkg } = await exportAll(fake, { content: { includeAttachments: false } });
    expect(pkg.counts.issuesIncluded).toBe(250);
    expect(pkg.counts.commentsIncluded).toBe(230 + 249);
  });

  it('matches a hand-calculated result for 500 mixed items', async () => {
    const issues = manyIssues(500);
    // One work item with 100 files that share a name, and one without any.
    issues[0].files = Array.from({ length: 100 }, (_, n) => ({
      id: String(700_000 + n),
      filename: 'same-name.txt',
      bytes: bytesOf(`copy ${n}`),
    }));
    issues[1].files = [];
    // 20 restricted comments that each bring a file.
    for (const item of issues.slice(10, 30)) {
      item.comments!.push({
        id: `6${item.id}`,
        body: doc('RESTRICTED-TEXT'),
        visibility: { type: 'role', value: 'Developers' },
        renderedBody: `<a href="/rest/api/3/attachment/content/8${item.id}">x</a>`,
      });
      item.files!.push({
        id: `8${item.id}`,
        filename: 'RESTRICTED-NAME.txt',
        bytes: bytesOf('RESTRICTED-BYTES'),
      });
    }
    // 5 secured items, and 1 file that can no longer be downloaded.
    for (const item of issues.slice(40, 45)) item.security = { id: '1', name: 'RESTRICTED-LEVEL' };
    const fake = new FakeJira(issues);
    fake.fault = (call) => (call.path.includes('/content/900100') ? { status: 404 } : undefined);

    const { pkg, everything, files } = await exportAll(fake);
    expect(pkg.state).toBe('PARTIAL');
    expect(pkg.counts).toMatchObject({
      issuesRequested: 500,
      issuesIncluded: 495,
      commentsIncluded: 495,
      // 498 single files, less 5 secured and 1 missing, plus the 100.
      filesIncluded: 592,
    });
    const tally: Record<string, number> = {};
    for (const { type, reason } of pkg.ledger) {
      if (reason && type !== 'field')
        tally[`${type} ${reason}`] = (tally[`${type} ${reason}`] ?? 0) + 1;
    }
    expect(tally).toEqual({
      'issue SECURED_ISSUE': 5,
      'comment RESTRICTED_COMMENT': 20,
      'attachment RESTRICTED_FILE': 20,
      'attachment DOWNLOAD_FAILED': 1,
    });
    expect([...files.keys()].filter((path) => path.includes('same-name'))).toHaveLength(100);
    expect(everything()).not.toContain('RESTRICTED-');
  }, 60_000);

  it.each([500, 2000])(
    'handles %i work items completely',
    async (count) => {
      const { pkg, files: extracted } = await exportAll(new FakeJira(manyIssues(count)));
      expect(pkg.state).toBe('COMPLETE');
      expect(pkg.counts).toMatchObject({
        issuesIncluded: count,
        commentsIncluded: count,
        filesIncluded: count,
      });
      expect(extracted.size).toBe(count * 2 + 4);
    },
    60_000,
  );
});

describe('throttling', () => {
  it('honours Retry-After and then completes', async () => {
    const fake = new FakeJira(manyIssues(2));
    const waits: number[] = [];
    const { plan, run } = await prepare(fake, {}, client(fake, waits));
    let first = true;
    fake.fault = (call) => {
      if (!call.path.includes('/comment') || !first) return undefined;
      first = false;
      return { status: 429, headers: { 'retry-after': '7' } };
    };
    await run.run();
    expect(waits.some((ms) => ms >= 6900 && ms <= 7000)).toBe(true);
    expect((await buildPackage(plan, run.issues, inlineDigester, NOW)).state).toBe('COMPLETE');
  });

  it('pauses instead of waiting for an hourly quota to reset', async () => {
    const fake = new FakeJira(manyIssues(2));
    const { run } = await prepare(fake);
    fake.fault = () => ({ status: 429, headers: { 'retry-after': '1800' } });
    await expect(run.run()).rejects.toMatchObject({
      code: 'RATE_LIMITED',
      retryAfterMs: 1_800_000,
    });
  });

  it('retries network errors but never authorization errors', async () => {
    const fake = new FakeJira(manyIssues(1));
    const jira = client(fake);
    fake.fault = (_call, count) => (count < 3 ? 'network' : undefined);
    await expect(jira.listFields()).resolves.not.toHaveLength(0);
    for (const [status, code] of [
      [401, 'AUTH_REQUIRED'],
      [403, 'FORBIDDEN'],
    ] as const) {
      fake.calls = [];
      fake.fault = () => ({ status });
      await expect(jira.listFields()).rejects.toMatchObject({ code });
      expect(fake.calls).toHaveLength(1);
    }
  });
});
