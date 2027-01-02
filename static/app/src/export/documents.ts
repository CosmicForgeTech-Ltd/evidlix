import type { RunCounts } from '../../../../src/shared/types';
import { groupByReason } from '../domain/ledger';
import {
  REASONS,
  type ExportPlan,
  type FileRecord,
  type FinalState,
  type IssueRecord,
  type JiraField,
  type LedgerItem,
} from '../domain/model';
import { extensionOf } from '../domain/files';
import { adfToHtml, type RenderContext } from './adf';
import { html, utc } from './escape';
import { formatField } from './fields';

export const STYLE = `
:root{color-scheme:light;--ink:#1c2b41;--soft:#505f79;--line:#d5dae3;--wash:#f5f7fa;--link:#0c55b8}
*{box-sizing:border-box}
body{margin:0 auto;max-width:960px;padding:40px 24px 80px;color:var(--ink);font:16px/1.55 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
h1{font-size:30px;line-height:1.2;margin:0 0 8px}h2{font-size:20px;margin:40px 0 12px}h3{font-size:17px;margin:24px 0 8px}h4,h5,h6{font-size:16px;margin:16px 0 8px}
p,ul,ol,blockquote,pre{margin:0 0 12px}a{color:var(--link)}
table{border-collapse:collapse;width:100%;font-size:15px}th,td{border-bottom:1px solid var(--line);padding:8px 12px 8px 0;text-align:left;vertical-align:top;overflow-wrap:anywhere}
th{font-weight:600}dl{display:grid;grid-template-columns:minmax(120px,200px) 1fr;gap:8px 24px;margin:0}dt{color:var(--soft)}dd{margin:0;overflow-wrap:anywhere}dd p:last-child{margin:0}
pre{background:var(--wash);padding:12px;overflow-x:auto;white-space:pre-wrap}code{font-family:ui-monospace,Consolas,monospace;font-size:.92em}
blockquote{border-left:3px solid var(--line);margin-left:0;padding-left:16px}.panel{background:var(--wash);padding:12px 16px;margin:0 0 12px;border-radius:4px}
.status{padding:16px 20px;border-radius:6px;margin:24px 0}.COMPLETE{background:#dcf5e7;color:#164b35}.PARTIAL{background:#fff3d1;color:#5c3b00}
.note{color:var(--soft)}.tag{border:1px solid var(--line);border-radius:3px;padding:0 6px;font-size:.88em}.comment{border-top:1px solid var(--line);padding:16px 0}
.scroll{overflow-x:auto}.tasks{list-style:none;padding-left:0}.num{text-align:right;font-variant-numeric:tabular-nums}
@media(max-width:600px){dl{grid-template-columns:1fr;gap:0}dd{margin-bottom:12px}}
@media print{body{max-width:none;padding:0}a{color:inherit}}
`;

/** Formats that can run code or show active content when opened. */
const ACTIVE = new Set(
  'app bat cmd com cpl docm dll exe hta htm html iso jar js jse lnk msi ps1 reg scr sh svg vbs wsf xhtml xlsm xml'.split(
    ' ',
  ),
);

export function page(title: string, body: string, styleHash: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src '${styleHash}'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>${html(title)}</title>
<style>${STYLE}</style>
</head>
<body>
<main>
${body}
</main>
</body>
</html>
`;
}

export function bytes(size: number): string {
  if (size < 1024) return `${size} B`;
  const units = ['KB', 'MB', 'GB'];
  let value = size / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`;
}

/** Encodes a package path for use in a relative link. */
const href = (path: string) => html(path.split('/').map(encodeURIComponent).join('/'));

const plural = (count: number, one: string, many = `${one}s`) =>
  `${count.toLocaleString('en')} ${count === 1 ? one : many}`;

const ITEM_LABEL = {
  issue: ['work item', 'work items'],
  comment: ['comment', 'comments'],
  attachment: ['file', 'files'],
  field: ['field value', 'field values'],
  content: ['field or comment', 'fields or comments'],
} as const;

export interface PlacedFile extends FileRecord {
  path: string;
  part: number;
}

export function indexPage(args: {
  plan: ExportPlan;
  state: FinalState;
  counts: RunCounts;
  ledger: readonly LedgerItem[];
  issues: readonly IssueRecord[];
  parts: number;
  finishedAt: string;
  issuePath: (issue: IssueRecord) => string;
}): string {
  const { plan, state, counts, ledger, issues, parts, issuePath } = args;
  const { handover } = plan;
  const groups = groupByReason(ledger);
  const showSummary = plan.fields.some((field) => field.id === 'summary');

  const facts = [
    ['Prepared for', handover.recipient],
    ['Prepared by', handover.preparedBy],
    ['Created', utc(args.finishedAt)],
    ['Reference', plan.runId],
  ].filter(([, value]) => value);

  const status =
    state === 'COMPLETE'
      ? '<strong>Complete.</strong> Everything that was approved for this handover is included. Deliberate exclusions are listed below.'
      : '<strong>Partial.</strong> Some of the content selected for this handover is missing. The reasons are listed below.';

  const missing = [
    ...(plan.preview.limitReached
      ? [
          '<li>More work items matched than could be included, so the rest were not considered.</li>',
        ]
      : []),
    ...plan.preview.warnings.map((warning) => `<li>${html(warning)}</li>`),
    ...groups.map(({ type, reason, count }) => {
      const [one, many] = ITEM_LABEL[type];
      return `<li>${plural(count, one, many)}: ${html(REASONS[reason])}.</li>`;
    }),
  ];

  return `<h1>${html(handover.title)}</h1>
<dl>${facts.map(([label, value]) => `<dt>${label}</dt><dd>${html(value)}</dd>`).join('')}</dl>
<div class="status ${state}">${status}</div>
${handover.note ? `<h2>Note</h2>${adfToHtml(handover.note)}` : ''}
<h2>What is included</h2>
<p>${plural(counts.issuesIncluded, 'work item')}, ${plural(counts.commentsIncluded, 'comment')} and ${plural(counts.filesIncluded, 'file')} (${bytes(counts.bytes)}).</p>
<p>Fields: ${plan.fields.length > 0 ? html(plan.fields.map((field) => field.name).join(', ')) : 'work item keys only'}.</p>
<h2>What is not included</h2>
${missing.length > 0 ? `<ul>${missing.join('')}</ul>` : '<p>No exclusions or failures were recorded.</p>'}
<p class="note">Fields that were not selected are not listed individually. Content that Jira hides from the person who prepared this package cannot be counted.</p>
<h2>Work items</h2>
<div class="scroll"><table><thead><tr><th>Key</th>${showSummary ? '<th>Summary</th>' : ''}${plan.content.includeComments ? '<th class="num">Comments</th>' : ''}${plan.content.includeAttachments ? '<th class="num">Files</th>' : ''}</tr></thead><tbody>
${issues
  .map((issue) => {
    const summary = issue.fields.summary;
    const files = issue.files.filter((file) => file.state === 'done').length;
    return `<tr><td><a href="${href(issuePath(issue))}">${html(issue.key)}</a></td>${showSummary ? `<td>${html(typeof summary === 'string' ? summary : '')}</td>` : ''}${plan.content.includeComments ? `<td class="num">${issue.comments.length}</td>` : ''}${plan.content.includeAttachments ? `<td class="num">${files}</td>` : ''}</tr>`;
  })
  .join('\n')}
</tbody></table></div>
<h2>Check this package</h2>
${parts > 1 ? `<p>This handover has ${parts} ZIP files. Extract all of them into the same folder before opening files or checking them.</p>` : ''}
<p><code>SHA256SUMS</code> lists a checksum for every file. On macOS or Linux, run <code>shasum -a 256 -c SHA256SUMS</code> in this folder. <code>manifest.json</code> holds the same information for software. Checksums show that files are unchanged since the package was made. They do not prove who made it: ask the sender to confirm the manifest checksum separately.</p>
`;
}

/** Gives each field and comment its own way to report content it cannot show. */
export interface PageContext {
  within(part: { type: 'field' | 'comment'; id: string; name: string | null }): RenderContext;
}

export function issuePage(
  plan: ExportPlan,
  issue: IssueRecord,
  files: readonly PlacedFile[],
  context: PageContext,
): string {
  const summaryField = plan.fields.find((field) => field.id === 'summary');
  // Every formatted value reports what it could not show, under the right name.
  const inField = (field: JiraField) =>
    context.within({ type: 'field', id: field.id, name: field.name });
  const summary = summaryField
    ? formatField(summaryField, issue.fields.summary, inField(summaryField)).text
    : '';
  const shown = plan.fields.filter(
    (field) => field.id !== 'summary' && !issue.missingFields.includes(field.id),
  );
  const long = (id: string) =>
    typeof issue.fields[id] === 'object' &&
    (issue.fields[id] as { type?: string } | null)?.type === 'doc';
  const short = shown.filter((field) => !long(field.id));
  const documents = shown.filter((field) => long(field.id));

  const withheldComments = issue.commentLedger.length;
  const otherFiles = issue.files.filter((file) => file.state !== 'done').length;

  return `<p><a href="../index.html">All work items</a></p>
<h1>${html(issue.key)}${summary ? `: ${html(String(summary))}` : ''}</h1>
${
  short.length > 0
    ? `<dl>${short
        .map(
          (field) =>
            `<dt>${html(field.name)}</dt><dd>${formatField(field, issue.fields[field.id], inField(field)).html}</dd>`,
        )
        .join('')}</dl>`
    : ''
}
${documents
  .map(
    (field) =>
      `<h2>${html(field.name)}</h2>${formatField(field, issue.fields[field.id], inField(field)).html}`,
  )
  .join('')}
${
  plan.content.includeComments
    ? `<h2>Comments</h2>${
        issue.commentsFailed
          ? '<p>Comments could not be read, so none are included.</p>'
          : issue.comments.length === 0
            ? '<p>No comments are included.</p>'
            : issue.comments
                .map(
                  (comment) =>
                    `<article class="comment"><p><strong>${html(comment.author)}</strong> <span class="note">${html(utc(comment.created))}${comment.updated && comment.updated !== comment.created ? `, edited ${html(utc(comment.updated))}` : ''}</span>${comment.restricted ? ' <span class="tag">Restricted in Jira</span>' : ''}</p>${adfToHtml(comment.body, context.within({ type: 'comment', id: comment.id, name: null }))}</article>`,
                )
                .join('')
      }${withheldComments > 0 ? `<p class="note">${plural(withheldComments, 'comment')} withheld.</p>` : ''}`
    : ''
}
${
  plan.content.includeAttachments
    ? `<h2>Files</h2>${
        files.length === 0
          ? '<p>No files are included.</p>'
          : `<div class="scroll"><table><thead><tr><th>Name</th><th>Added</th><th class="num">Size</th></tr></thead><tbody>${files
              .map(
                (file) =>
                  `<tr><td><a href="../${href(file.path)}" download>${html(file.filename)}</a>${ACTIVE.has(extensionOf(file.filename)) ? '<br><span class="note">This file type can contain active content. Open it only if you trust its author.</span>' : ''}</td><td>${html(utc(file.created))}</td><td class="num">${bytes(file.size)}</td></tr>`,
              )
              .join('')}</tbody></table></div>`
      }${otherFiles > 0 ? `<p class="note">${plural(otherFiles, 'file')} not included.</p>` : ''}`
    : ''
}
`;
}
