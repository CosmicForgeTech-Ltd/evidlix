import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import type { JiraField } from '../../static/app/src/domain/model';
import { compareKeys, parseIssueKeys } from '../../static/app/src/domain/keys';
import { adfToHtml, adfToText } from '../../static/app/src/export/adf';
import { crc32 } from '../../static/app/src/export/digest';
import { csvCell, safeSegment, safeUrl, slug, utc } from '../../static/app/src/export/escape';
import { formatField } from '../../static/app/src/export/fields';
import { buildZip } from '../../static/app/src/export/zip';
import { bytesOf, doc, FakeJira } from '../support/fakeJira';
import { exportAll } from '../support/harness';

const HOSTILE = '"><img src=x onerror=alert(1)><script>alert(2)</script>\'';

describe('generated pages', () => {
  it('contain no markup, script or unsafe link from Jira content', async () => {
    const hostileDoc = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            {
              type: 'text',
              text: HOSTILE,
              marks: [{ type: 'link', attrs: { href: 'javascript:alert(3)' } }],
            },
            {
              type: 'text',
              text: 'ok',
              marks: [{ type: 'link', attrs: { href: 'https://example.invalid/?a="><script>' } }],
            },
            { type: 'mention', attrs: { text: HOSTILE } },
            { type: 'status', attrs: { text: HOSTILE } },
            { type: 'inlineCard', attrs: { url: 'data:text/html,<script>1</script>' } },
          ],
        },
        {
          type: 'heading',
          attrs: { level: '1 onclick=alert(1)' },
          content: [{ type: 'text', text: 'h' }],
        },
        { type: 'orderedList', attrs: { order: '2" onclick="x' }, content: [] },
        {
          type: 'table',
          content: [
            {
              type: 'tableRow',
              content: [{ type: 'tableCell', attrs: { colspan: '2" onload="x' }, content: [] }],
            },
          ],
        },
        { type: HOSTILE, content: [{ type: 'text', text: HOSTILE }] },
        {
          type: 'codeBlock',
          content: [{ type: 'text', text: '</code></pre><script>alert(4)</script>' }],
        },
      ],
    };
    const fake = new FakeJira([
      {
        id: '1',
        key: 'DEMO-1',
        fields: { summary: HOSTILE, description: hostileDoc, status: { name: HOSTILE } },
        comments: [{ id: '1', author: HOSTILE, body: hostileDoc }],
        files: [{ id: '5', filename: '<svg onload=alert(1)>.svg', bytes: bytesOf('<svg/>') }],
      },
    ]);
    const { files, text } = await exportAll(fake, { title: HOSTILE });
    for (const path of [...files.keys()].filter((name) => name.endsWith('.html'))) {
      const { document } = new JSDOM(text(path)).window;
      expect(
        document.querySelectorAll('script,img,svg,iframe,object,embed,link,form,input'),
      ).toHaveLength(0);
      for (const element of document.querySelectorAll('*')) {
        for (const { name, value } of element.attributes) {
          expect(name).not.toMatch(/^on|^style$|^src/);
          if (name === 'href') expect(value).not.toMatch(/^\s*(javascript|data|vbscript):/i);
        }
      }
      expect(document.querySelector('meta[http-equiv]')?.getAttribute('content')).toContain(
        "default-src 'none'",
      );
    }
    expect(text('issues/DEMO-1.html')).toContain('can contain active content');
    expect(text('links.csv')).toContain('https://example.invalid/');
  });

  it('keep the meaning of ordinary rich text', () => {
    const value = {
      type: 'doc',
      content: [
        { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Title' }] },
        {
          type: 'bulletList',
          content: [
            {
              type: 'listItem',
              content: [
                {
                  type: 'paragraph',
                  content: [
                    { type: 'text', text: 'A', marks: [{ type: 'strong' }, { type: 'em' }] },
                  ],
                },
              ],
            },
          ],
        },
        {
          type: 'taskList',
          content: [
            {
              type: 'taskItem',
              attrs: { state: 'DONE' },
              content: [{ type: 'text', text: 'Ship' }],
            },
          ],
        },
        {
          type: 'paragraph',
          content: [
            { type: 'date', attrs: { timestamp: '1767225600000' } },
            { type: 'hardBreak' },
            { type: 'text', text: 'end' },
          ],
        },
      ],
    };
    expect(adfToHtml(value)).toBe(
      '<h3>Title</h3><ul><li><p><em><strong>A</strong></em></p></li></ul><ul class="tasks"><li>[x] Ship</li></ul><p>2026-01-01<br>end</p>',
    );
    expect(adfToText(value)).toBe('Title\nA\n\nShip\n2026-01-01\nend');
  });

  it('survive malformed and very deep documents', () => {
    let deep: object = { type: 'paragraph', content: [{ type: 'text', text: 'x' }] };
    for (let i = 0; i < 5000; i += 1) deep = { type: 'blockquote', content: [deep] };
    const seen: string[] = [];
    expect(
      adfToHtml({ type: 'doc', content: [deep] }, { onUnsupported: (type) => seen.push(type) }),
    ).toContain('nested too deeply');
    expect(seen).toHaveLength(1);
    for (const bad of [
      null,
      5,
      [],
      {},
      { type: 'doc', content: 'x' },
      { type: 'doc', content: [null, 3, { type: 'date', attrs: { timestamp: 'x' } }] },
    ]) {
      expect(() => adfToHtml(bad)).not.toThrow();
      expect(() => adfToText(bad)).not.toThrow();
    }
  });
});

describe('spreadsheet cells', () => {
  it.each([
    '=1+1',
    '+1',
    '-1',
    '@SUM(A1)',
    '\t=1',
    '\r=1',
    '  =1',
    '\n=1',
    '＝1',
    '－1',
    '\u00a0=1',
  ])('neutralise %j', (value) => {
    expect(csvCell(value).startsWith(`"'`)).toBe(true);
  });
  it('leave numbers and ordinary text alone and escape quotes', () => {
    expect(csvCell(-5)).toBe('-5');
    expect(csvCell('a=b')).toBe('"a=b"');
    expect(csvCell('say "hi", ok\nnext')).toBe('"say ""hi"", ok\nnext"');
  });
});

describe('file names', () => {
  it.each([
    ['../../etc/passwd', '_.._etc_passwd'],
    ['..\\..\\evil.bat', '_.._evil.bat'],
    ['C:\\x.txt', 'C__x.txt'],
    ['CON', '_CON'],
    ['nul.txt', '_nul.txt'],
    ['...', 'file'],
    ['', 'file'],
    ['trailing. ', 'trailing'],
    ['a\u0000b\u001f.txt', 'a_b_.txt'],
    ['invoice\u202efdp.exe', 'invoice_fdp.exe'],
    ['Résumé 2026.pdf', 'Résumé 2026.pdf'],
  ])('%j becomes %j', (input, expected) => expect(safeSegment(input)).toBe(expected));

  it('are shortened by bytes without losing the extension or splitting characters', () => {
    const name = safeSegment(`${'😀'.repeat(200)}.pdf`);
    expect(new TextEncoder().encode(name).length).toBeLessThanOrEqual(120);
    expect(name).toMatch(/^(😀)+\.pdf$/u);
  });

  it('cannot escape the archive folder even if sanitising were bypassed', () => {
    for (const path of ['../a', 'a/../b', '/a', 'a//b', 'a\\b', 'C:/a', './a', 'a\nb']) {
      expect(() =>
        buildZip(
          [{ path, data: bytesOf('x'), crc32: 0, size: 1, storedSize: 1, method: 'store' }],
          new Date(),
        ),
      ).toThrow('unsafe');
    }
  });

  it('with the same name in different letter case stay separate', async () => {
    const { files } = await exportAll(
      new FakeJira([
        {
          id: '1',
          key: 'DEMO-1',
          fields: {},
          files: [
            { id: '1', filename: 'A.txt', bytes: bytesOf('1') },
            { id: '2', filename: 'a.TXT', bytes: bytesOf('2') },
          ],
        },
      ]),
    );
    const paths = [...files.keys()].map((path) => path.toLowerCase());
    expect(new Set(paths).size).toBe(paths.length);
  });
});

describe('field values', () => {
  const field = (type: string, id = 'customfield_1'): JiraField => ({
    id,
    name: 'F',
    custom: true,
    type,
    containsPeople: false,
  });
  it.each([
    ['user', { accountId: 'ACC', emailAddress: 'a@example.invalid', displayName: 'Ada' }, 'Ada'],
    ['array', [{ value: 'One' }, { name: 'Two' }, 'Three'], 'One, Two, Three'],
    ['option-with-child', { value: 'EU', child: { value: 'DE' } }, 'EU / DE'],
    ['number', 0, 0],
    ['number', -3.5, -3.5],
    ['boolean', false, 'false'],
    ['datetime', '2026-11-02T09:30:00.000+0200', '2026-11-02 07:30:00 UTC'],
    ['date', '2026-11-02', '2026-11-02'],
    [
      'timetracking',
      { originalEstimate: '3h', timeSpent: '1h' },
      'Original estimate: 3h, Logged: 1h',
    ],
    ['issuelink', { key: 'X-1', fields: { summary: 'PRIVATE' } }, 'X-1'],
    ['string', '', ''],
    ['string', null, ''],
  ])('%s', (type, value, expected) => expect(formatField(field(type), value).text).toBe(expected));

  it('flags values it cannot express instead of guessing', () => {
    const seen: string[] = [];
    const out = formatField(
      field('any'),
      { accountId: 'ACC', odd: 1 },
      { onUnsupported: (type) => seen.push(type) },
    );
    expect(out.text).toBe('[Value cannot be shown outside Jira]');
    expect(seen).toEqual(['field "F"']);
  });
});

describe('small helpers', () => {
  it('parse, validate and order keys', () => {
    expect(parseIssueKeys('demo-2, DEMO-10;demo-2\nnope X-0 <b>')).toEqual({
      keys: ['DEMO-2', 'DEMO-10'],
      invalid: ['nope', 'X-0', '<b>'],
    });
    expect(['B-1', 'A-10', 'A-9'].sort(compareKeys)).toEqual(['A-9', 'A-10', 'B-1']);
  });
  it('match known values', () => {
    expect(crc32(bytesOf('123456789'))).toBe(0xcbf43926);
    expect(slug('Über Größe!! 2026')).toBe('uber-groe-2026');
    expect(slug('日本')).toBe('handover');
    expect(safeUrl('HTTPS://example.invalid')).toBe('https://example.invalid/');
    expect(safeUrl('//example.invalid')).toBeNull();
    expect(utc('not a date')).toBe('not a date');
    expect(doc('x').type).toBe('doc');
  });
});
