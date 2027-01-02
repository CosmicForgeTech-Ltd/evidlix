import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { inlineDigester } from '../../static/app/src/export/digest';
import { buildPackage } from '../../static/app/src/export/package';
import { verifyArchives } from '../../static/app/src/export/verify';
import {
  bytesOf,
  doc,
  FakeJira,
  manyIssues,
  type FakeComment,
  type FakeIssue,
} from '../support/fakeJira';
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

  it('checks the files against the separately confirmed manifest even if sums are replaced', async () => {
    const { pkg, files, text } = await exportAll(new FakeJira(manyIssues(1)));
    const path = 'summary.csv';
    const changed = bytesOf('changed');
    const hash = createHash('sha256').update(changed).digest('hex');
    files.set(path, changed);
    files.set(
      'SHA256SUMS',
      bytesOf(
        text('SHA256SUMS').replace(/^[a-f0-9]{64} {2}summary[.]csv$/m, hash + '  summary.csv'),
      ),
    );
    const zip = zipSync(
      Object.fromEntries([...files].map(([key, data]) => ['evidlix-test/' + key, data])),
    );
    const dir = mkdtempSync(join(tmpdir(), 'evidlix-'));
    try {
      const file = join(dir, 'changed.zip');
      writeFileSync(file, zip);
      expect(() =>
        execFileSync(
          'node',
          ['scripts/verify-package.mjs', file, '--manifest', pkg.manifestSha256],
          { stdio: 'pipe' },
        ),
      ).toThrow(/summary.csv/);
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
    expect(everything()).not.toContain('KNOWN');
    fake.issues[0].comments!.shift();
    expect((await exportAll(fake)).everything()).toContain('KNOWN');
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

describe('which files a restricted comment brings', () => {
  const secret = { jsdPublic: false as const };
  const media = (attrs: object, type = 'media') => ({
    type: 'doc',
    content: [{ type: 'mediaSingle', content: [{ type, attrs: { type: 'file', ...attrs } }] }],
  });
  /** The markup that a real Jira Cloud site returned for a file and for an image. */
  const renderedFile = (id: string, uuid: string) =>
    `<p><span class="nobr"><a href="/rest/api/3/attachment/content/${id}" title="x attached to DEMO-1" data-attachment-type="file" data-attachment-name="x" data-media-services-type="file" data-media-services-id="${uuid}" rel="noreferrer">x<sup><img class="rendericon" src="/images/icons/link_attachment_7.gif"/></sup></a></span></p>`;
  const renderedImage = (id: string, uuid: string) =>
    `<p><span class="image-wrap"><a id="1_thumb" href="/rest/api/3/attachment/content/${id}" file-preview-id="${id}"><jira-attachment-thumbnail url="https://x.invalid/rest/api/3/attachment/thumbnail/${id}?default=false"><img src="https://x.invalid/rest/api/3/attachment/thumbnail/${id}" data-attachment-type="thumbnail" data-media-services-id="${uuid}" /></jira-attachment-thumbnail></a></span></p>`;
  const file = (id: string, filename = `file-${id}.txt`) => ({
    id,
    filename,
    bytes: bytesOf(`BYTES-${id}`),
  });
  const outcome = async (comments: FakeComment[], files = [file('81'), file('82')]) => {
    const { pkg, everything } = await exportAll(new FakeJira([issue(1, { comments, files })]));
    const all = everything();
    const result: Record<string, string | null> = {};
    for (const item of pkg.ledger.filter((entry) => entry.type === 'attachment')) {
      result[String(item.id)] = item.reason;
      // Names, bytes and IDs of withheld files appear nowhere in the package.
      if (item.reason) expect(all).not.toMatch(new RegExp(`BYTES-${item.id}|${item.id}-`));
      else expect(all).toContain(`BYTES-${item.id}`);
    }
    return result;
  };

  it('finds exactly the right ones from real Jira markup, duplicate names included', async () => {
    for (const rendered of [renderedFile, renderedImage]) {
      expect(
        await outcome(
          [{ id: '1', ...secret, body: media({ id: 'u-1' }), renderedBody: rendered('81', 'u-1') }],
          [file('81', 'same.txt'), file('82', 'same.txt')],
        ),
      ).toEqual({ 81: 'RESTRICTED_FILE', 82: null });
    }
  });

  it('does not count a plain link as the explanation for an embedded file', async () => {
    expect(
      await outcome([
        {
          id: '1',
          ...secret,
          body: media({ id: 'u-unknown' }),
          renderedBody: '<a href="/secure/attachment/81/x">link</a>',
        },
      ]),
    ).toEqual({ 81: 'RESTRICTED_FILE', 82: 'RESTRICTION_UNCERTAIN' });
  });

  it('withholds every file with a name that was used without an ID', async () => {
    expect(
      await outcome(
        [{ id: '1', ...secret, body: media({ id: 'u', alt: 'same.txt' }, 'mediaInline') }],
        [file('81', 'same.txt'), file('82', 'same.txt'), file('83')],
      ),
    ).toEqual({ 81: 'RESTRICTED_FILE', 82: 'RESTRICTED_FILE', 83: null });
  });

  it('treats file names and links in the text as references', async () => {
    expect(await outcome([{ id: '1', ...secret, body: doc('see FILE-81.txt') }])).toEqual({
      81: 'RESTRICTION_UNCERTAIN',
      82: null,
    });
    const link = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            {
              type: 'text',
              text: 'here',
              marks: [
                {
                  type: 'link',
                  attrs: { href: 'https://x.invalid/rest/api/3/attachment/content/82' },
                },
              ],
            },
          ],
        },
      ],
    };
    expect(await outcome([{ id: '1', ...secret, body: link }])).toEqual({
      81: null,
      82: 'RESTRICTED_FILE',
    });
  });

  it('keeps unresolved restricted media private even beside a public reference', async () => {
    expect(
      await outcome([
        { id: '1', body: media({ id: 'p' }), renderedBody: renderedFile('81', 'p') },
        { id: '2', ...secret, body: media({ id: 'unknown' }) },
      ]),
    ).toEqual({ 81: 'RESTRICTION_UNCERTAIN', 82: 'RESTRICTION_UNCERTAIN' });
  });

  it('lets the restriction win when two comments show the same file', async () => {
    const shared = { body: media({ id: 'u-1' }), renderedBody: renderedFile('81', 'u-1') };
    expect(
      await outcome([
        { id: '1', ...shared },
        { id: '2', ...shared, visibility: { type: 'group', value: 'staff' } },
      ]),
    ).toEqual({ 81: 'RESTRICTED_FILE', 82: null });
  });

  const nested = (depth: number): object =>
    depth === 0
      ? { type: 'media', attrs: { type: 'file', id: 'deep' } }
      : { type: 'panel', content: [nested(depth - 1)] };
  it.each([
    ['a body that is not a document', 'text'],
    ['a missing body', undefined],
    ['damaged content', { type: 'doc', content: 'x' }],
    ['content nested too deeply to inspect', { type: 'doc', content: [nested(70)] }],
    ['media without any details', { type: 'doc', content: [{ type: 'media' }] }],
  ])('withholds all files after a restricted comment with %s', async (_name, body) => {
    expect(await outcome([{ id: '1', ...secret, body }])).toEqual({
      81: 'RESTRICTION_UNCERTAIN',
      82: 'RESTRICTION_UNCERTAIN',
    });
  });

  it('treats a reply like the comment it answers', async () => {
    const reply = { body: doc('REPLY'), renderedBody: renderedFile('82', 'x') };
    const fake = (parent?: FakeComment) =>
      new FakeJira([
        issue(1, {
          files: [file('82')],
          comments: [...(parent ? [parent] : []), { id: '2', parentId: '1', ...reply }],
        }),
      ]);
    for (const [parent, comment, attachment] of [
      [{ id: '1', body: doc('P') }, null, null],
      [{ id: '1', body: doc('P'), ...secret }, 'RESTRICTION_UNCERTAIN', 'RESTRICTED_FILE'],
      [undefined, 'RESTRICTION_UNCERTAIN', 'RESTRICTED_FILE'],
    ] as const) {
      const { pkg, everything } = await exportAll(fake(parent));
      const find = (id: string) => pkg.ledger.find((item) => item.id === id)?.reason;
      expect(find('82')).toBe(attachment);
      if (comment) expect(everything()).not.toContain('REPLY');
      else expect(find('2')).toBe(null);
    }
  });
});

describe('access that changes without changing the time of the last update', () => {
  const setup = async () => {
    const fake = new FakeJira([
      issue(1, {
        comments: [{ id: '1', body: doc('NOW-PRIVATE') }],
        files: [{ id: '5', filename: 'now-private.txt', bytes: bytesOf('PRIVATE-BYTES') }],
      }),
      issue(2, {
        comments: [{ id: '2', body: doc('STAYS') }],
        files: [{ id: '6', filename: 'stays.txt', bytes: bytesOf('STAYS-TOO') }],
      }),
    ]);
    const { run } = await prepare(fake);
    return { fake, run, one: fake.issues[0] };
  };
  const changes: [string, (issue: FakeIssue) => void, RegExp][] = [
    [
      'a comment is restricted to a role',
      (i) => (i.comments![0].visibility = { type: 'role', value: 'Team' }),
      /NOW-PRIVATE/,
    ],
    ['a comment becomes internal', (i) => (i.comments![0].jsdPublic = false), /NOW-PRIVATE/],
    ['a comment is hidden from this user', (i) => (i.comments![0].onlyFor = ['x']), /NOW-PRIVATE/],
    ['a comment is deleted', (i) => (i.comments = []), /NOW-PRIVATE/],
    [
      'a file is hidden from this user',
      (i) => (i.files![0].onlyFor = ['x']),
      /PRIVATE-BYTES|5-now/,
    ],
    ['a file is deleted', (i) => (i.files = []), /PRIVATE-BYTES|5-now/],
    [
      'a file is listed but denied',
      (i) => (i.files![0].contentDenied = true),
      /PRIVATE-BYTES|5-now/,
    ],
    [
      'a restricted comment now shows a file',
      (i) =>
        (i.comments![0] = {
          ...i.comments![0],
          jsdPublic: false,
          renderedBody: '/rest/api/3/attachment/content/5',
        }),
      /NOW-PRIVATE|PRIVATE-BYTES|5-now/,
    ],
    [
      'the item gets a security level',
      (i) => (i.security = { id: '1', name: 'L' }),
      /DEMO-1|PRIVATE/,
    ],
    ['the item is hidden or deleted', (i) => (i.onlyFor = ['x']), /DEMO-1|PRIVATE/],
  ];

  it.each(changes)('is noticed before a download: %s', async (_name, change, gone) => {
    const { run, one } = await setup();
    await run.run();
    expect(await run.confirm()).toBe(true);
    change(one);
    expect(await run.confirm()).toBe(false);
    await run.run();
    const pkg = await buildPackage(run.plan, run.issues, inlineDigester, NOW);
    const { everything } = await open(pkg);
    expect(everything()).not.toMatch(gone);
    expect(everything()).toContain('STAYS-TOO');
    expect(await run.confirm()).toBe(true);
  });

  it.each(changes)('is noticed while the export runs: %s', async (_name, change, gone) => {
    const { fake, run, one } = await setup();
    let done = false;
    fake.before = (call) => {
      // Right after the content was collected and before it is checked.
      if (done || !call.path.endsWith('/bulkfetch')) return;
      if (!(call.body?.fields as string[]).includes('summary')) {
        done = true;
        change(one);
      }
    };
    await run.run();
    expect(done).toBe(true);
    if (!(await run.confirm())) await run.run();
    const { everything } = await open(
      await buildPackage(run.plan, run.issues, inlineDigester, NOW),
    );
    expect(everything()).not.toMatch(gone);
  });

  it('rechecks omitted files and issues before releasing the internal report', async () => {
    const { fake, one } = await setup();
    const { run } = await prepare(fake, { excludedIssues: ['1002'], excludedFiles: ['5'] });
    await run.run();
    await run.recheckCollected();
    expect(await run.confirmReport()).toBe(true);
    one.files![0].contentDenied = true;
    expect(await run.confirmReport()).toBe(false);
    one.files![0].contentDenied = false;
    fake.issues[1].onlyFor = ['other'];
    expect(await run.confirmReport()).toBe(false);
  });

  it('retains a file denial across a simultaneous sign-out', async () => {
    const { run, one, fake } = await setup();
    await run.run();
    one.files![0].contentDenied = true;
    fake.fault = (call) => (call.path.endsWith('/attachment/6') ? { status: 401 } : undefined);
    await expect(run.confirm()).rejects.toMatchObject({ code: 'AUTH_REQUIRED' });
    fake.fault = null;
    expect(await run.confirm()).toBe(false);
  });

  it('never authorizes an old archive after a partially failed access check', async () => {
    const { fake, run, one } = await setup();
    await run.run();
    one.onlyFor = ['someone-else'];
    fake.fault = (call) => (call.path.endsWith('/attachment/6') ? { status: 401 } : undefined);
    await expect(run.confirm()).rejects.toMatchObject({ code: 'AUTH_REQUIRED' });
    fake.fault = null;
    expect(await run.confirm()).toBe(false);
  });

  it('detects an added internal reference even if issue timestamps do not change', async () => {
    const { run, one } = await setup();
    await run.run();
    one.comments!.push({ id: '3', jsdPublic: false, body: doc('now-private.txt') });
    expect(await run.confirm()).toBe(false);
  });

  it('fails instead of guessing when a check cannot be completed', async () => {
    const { fake, run } = await setup();
    await run.run();
    for (const [path, fault, code] of [
      ['/bulkfetch', { status: 500 }, 'PROVIDER_UNAVAILABLE'],
      ['/comment/list', 'network', 'PROVIDER_UNAVAILABLE'],
      ['/attachment/5', { status: 401 }, 'AUTH_REQUIRED'],
      ['/attachment/5', { status: 429, headers: { 'retry-after': '900' } }, 'RATE_LIMITED'],
    ] as const) {
      fake.fault = (call) => (call.path.endsWith(path) ? fault : undefined);
      await expect(run.confirm()).rejects.toMatchObject({ code });
    }
    fake.fault = null;
    expect(await run.confirm()).toBe(true);
  });

  it('does not report a change when Jira only answers the quick check differently', async () => {
    const { fake, run } = await setup();
    await run.run();
    fake.fault = (call) =>
      call.path.endsWith('/comment/list')
        ? { status: 200, body: new TextEncoder().encode('{"values":[{"id":"1"}]}') }
        : undefined;
    expect(await run.confirm()).toBe(true);
  });
});

describe('content that cannot be reproduced', () => {
  const macro = { type: 'doc', content: [{ type: 'extension', attrs: { key: 'chart' } }] };
  it('makes the package partial, and every record of it agrees', async () => {
    const fake = new FakeJira([
      issue(1, {
        fields: {
          summary: 'x',
          description: macro,
          status: { strange: true },
        },
        comments: [
          { id: '1', body: macro },
          { id: '2', body: { type: 'doc', content: [null, 'x', { type: 'text' }] } },
          { id: '3', body: doc('fine') },
          { id: '4', body: 42 },
        ],
      }),
      issue(2),
    ]);
    const { pkg, manifest, text } = await exportAll(fake);
    expect(pkg.state).toBe('PARTIAL');
    const parts = pkg.ledger.filter((item) => item.reason === 'CONTENT_NOT_REPRODUCED');
    expect(parts.map((item) => item.id)).toEqual(['status', 'description', '1', '2', '4']);
    expect(pkg.counts.failed).toBe(5);
    expect(manifest.counts).toEqual(pkg.counts);
    expect(manifest.run.state).toBe('PARTIAL');
    expect(manifest.items.filter((item) => item.reason === 'CONTENT_NOT_REPRODUCED')).toHaveLength(
      5,
    );
    expect(text('index.html')).toContain('5 fields or comments: Some content could not be shown');
    expect(text('summary.csv')).toMatch(/"DEMO-1".*,5\r\n/);
    expect(text('summary.csv')).toContain('[Some content cannot be shown outside Jira]');
    expect(await pkg.internalReport.text()).toContain('"description"'.slice(1, -1));
  });

  it('does not mistake looks or embedded files for lost content', async () => {
    const styled = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'a', marks: [{ type: 'textColor' }, { type: 'strong' }] },
          ],
        },
        { type: 'media', attrs: { type: 'file', id: 'u' } },
      ],
    };
    const { pkg, text } = await exportAll(
      new FakeJira([issue(1, { fields: { summary: 'x', description: styled, status: null } })]),
    );
    expect(pkg.state).toBe('COMPLETE');
    expect(text('issues/DEMO-1.html')).toContain('<strong>a</strong>');
  });
});

describe('the finished archive', () => {
  const pathOf = (name: string) => `evidlix-march-handover/${name}`;
  it('is read back, so damage of any kind is found before it can be downloaded', async () => {
    const { pkg, files, manifest } = await exportAll(new FakeJira(manyIssues(2, 300)));
    const sha = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');
    const expected = new Map(
      [...files].map(([path, data]) => [pathOf(path), { bytes: data.length, sha256: sha(data) }]),
    );
    const zip = pkg.parts[0].blob;
    const check = (blobs: Blob[], want = expected, max = 1e6) =>
      verifyArchives(blobs, want, max, inlineDigester);
    await expect(check([zip])).resolves.toBeUndefined();
    expect(manifest.items.length).toBeGreaterThan(0);

    const raw = new Uint8Array(await zip.arrayBuffer());
    // One changed byte anywhere in a stored file.
    const at = Buffer.from(raw).indexOf(Buffer.from(new Uint8Array(300).fill(2)));
    const flipped = raw.slice();
    flipped[at + 150] ^= 1;
    await expect(check([new Blob([flipped])])).rejects.toThrow('does not match');
    await expect(check([new Blob([raw.slice(0, -1)])])).rejects.toThrow('damaged');
    await expect(check([new Blob([raw, new Uint8Array(1)])])).rejects.toThrow('damaged');
    await expect(check([zip, zip])).rejects.toThrow('unexpected');
    await expect(check([])).rejects.toThrow('missing');
    await expect(check([zip], expected, 100)).rejects.toThrow('larger');
    const fewer = new Map(expected);
    fewer.delete(pathOf('index.html'));
    await expect(check([zip], fewer)).rejects.toThrow('unexpected');
    await expect(
      check([zip], new Map(expected).set(pathOf('extra'), { bytes: 0, sha256: '' })),
    ).rejects.toThrow('missing');
  });

  it('is not handed over when the browser returns different bytes than it hashed', async () => {
    const { run } = await prepare(new FakeJira(manyIssues(1)));
    await run.run();
    run.issues[0].files[0].blob = new Blob([new Uint8Array(64)]);
    await expect(buildPackage(run.plan, run.issues, inlineDigester, NOW)).rejects.toThrow();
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
    // It only looks; it downloads nothing.
    expect(fake.calls.some((call) => call.path.includes('/content/'))).toBe(false);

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

  it.each([26_000, 26_500, 27_000, 41_111])(
    'splits packages into parts that stay below %i bytes, documents included',
    async (partBytes) => {
      const result = await exportAll(new FakeJira(manyIssues(12, 5000)), { limits: { partBytes } });
      const { pkg, manifest, files, text } = result;
      expect(pkg.parts.length).toBeGreaterThan(2);
      expect(manifest.parts).toBe(pkg.parts.length);
      for (const { blob } of pkg.parts) expect(blob.size).toBeLessThanOrEqual(partBytes);
      expect(pkg.parts[0].name).toBe(`evidlix-march-handover-part-1-of-${pkg.parts.length}.zip`);
      expect(text('SHA256SUMS').trim().split('\n')).toHaveLength(files.size - 1);
      // The manifest says where each file really is.
      const inPart = await Promise.all(
        pkg.parts.map(async (part) => (await open({ ...pkg, parts: [pkg.parts[0], part] })).files),
      );
      for (const item of manifest.items.filter((entry) => entry.type === 'attachment')) {
        expect(inPart[(item as { part?: number }).part! - 1].has(item.path!)).toBe(true);
      }
    },
  );

  it('refuses a package that cannot fit, instead of exceeding a limit', async () => {
    for (const limits of [{ partBytes: 2000 }, { partBytes: 26_000, maxParts: 2 }]) {
      await expect(exportAll(new FakeJira(manyIssues(12, 5000)), { limits })).rejects.toMatchObject(
        { code: 'LIMIT_REACHED' },
      );
    }
  });

  it('applies limits that became smaller to files already collected', async () => {
    const fake = new FakeJira([issue(1, { files })]);
    const { plan, run } = await prepare(fake);
    await run.run();
    run.useLimits({ ...plan.limits, maxFileBytes: 5, maxFiles: 2 });
    await run.run();
    const pkg = await buildPackage(run.plan, run.issues, inlineDigester, NOW);
    expect(pkg.ledger.filter((item) => item.type === 'attachment').map((i) => i.reason)).toEqual([
      null,
      null,
      'FILE_TOO_LARGE',
      'FILE_LIMIT_REACHED',
    ]);
    run.useLimits(plan.limits);
    await run.run();
    expect(
      (await buildPackage(run.plan, run.issues, inlineDigester, NOW)).counts.filesIncluded,
    ).toBe(3);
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
