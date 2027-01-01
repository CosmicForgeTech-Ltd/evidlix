import type { RunCounts } from '../../../../src/shared/types';
import { buildLedger, countLedger, finalState } from '../domain/ledger';
import { compareKeys } from '../domain/keys';
import {
  REASONS,
  type ExportPlan,
  type FinalState,
  type IssueRecord,
  type LedgerItem,
} from '../domain/model';
import { digestBytes, type Digester } from './digest';
import { indexPage, issuePage, page, STYLE, type PlacedFile } from './documents';
import { csv, safeSegment, slug } from './escape';
import { formatField } from './fields';
import { buildZip, type ZipEntry } from './zip';

export const MANIFEST_FORMAT = 'evidlix-manifest/1';

export interface PackagePart {
  name: string;
  blob: Blob;
}

export interface HandoverPackage {
  state: FinalState;
  counts: RunCounts;
  ledger: LedgerItem[];
  parts: PackagePart[];
  manifestSha256: string;
  /** For the preparer only: names and sizes of everything that was left out. */
  internalReport: Blob;
  createdAt: number;
}

interface Written {
  path: string;
  bytes: number;
  sha256: string;
}

/** Turns collected work into ZIP files, an index, a manifest and checksums. */
export async function buildPackage(
  plan: ExportPlan,
  records: readonly IssueRecord[],
  digester: Digester,
  now: Date,
): Promise<HandoverPackage> {
  const ledger = buildLedger(plan, records);
  const state = finalState(plan, ledger);
  const counts = countLedger(ledger);
  const issues = records
    .filter((issue) => issue.state === 'done')
    .sort((a, b) => compareKeys(a.key, b.key));
  const issuePath = (issue: IssueRecord) => `issues/${safeSegment(issue.key)}.html`;
  const { files, parts } = placeFiles(issues, plan.limits.partBytes);

  const documents: ZipEntry[] = [];
  const written: Written[] = [];
  const write = async (path: string, text: string): Promise<Written> => {
    const packed = await digester.text(text);
    documents.push({
      path,
      data: packed.data,
      crc32: packed.crc32,
      size: packed.size,
      storedSize: packed.data.length,
      method: 'deflate',
    });
    const entry = { path, bytes: packed.size, sha256: packed.sha256 };
    written.push(entry);
    return entry;
  };

  const styleHash = `sha256-${base64((await digestBytes(new TextEncoder().encode(STYLE))).sha256)}`;
  const finishedAt = now.toISOString();

  await write(
    'index.html',
    page(
      plan.handover.title,
      indexPage({ plan, state, counts, ledger, issues, parts, finishedAt, issuePath }),
      styleHash,
    ),
  );

  const links: string[][] = [];
  const unsupported = new Set<string>();
  for (const issue of issues) {
    const seen = new Set<string>();
    const body = issuePage(plan, issue, files.get(issue.id) ?? [], {
      onLink: (url) => {
        if (!seen.has(url)) links.push([issue.key, url]);
        seen.add(url);
      },
      onUnsupported: (type) => unsupported.add(type),
    });
    await write(issuePath(issue), page(issue.key, body, styleHash));
  }

  await write('summary.csv', summaryCsv(plan, issues));
  if (links.length > 0) {
    await write('links.csv', csv([['Work item', 'Link (not downloaded)'], ...links]));
  }

  const manifest = {
    format: MANIFEST_FORMAT,
    generator: { name: 'Evidlix', version: plan.appVersion },
    run: { id: plan.runId, startedAt: plan.startedAt, finishedAt, state },
    handover: plan.handover,
    scope: {
      type: plan.scopeType,
      limitReached: plan.preview.limitReached,
      warnings: plan.preview.warnings,
    },
    selection: {
      fields: plan.fields.map(({ id, name }) => ({ id, name })),
      comments: plan.content.includeComments,
      attachments: plan.content.includeAttachments,
      attachmentTypes: plan.content.attachmentExtensions,
      maxFileBytes: Math.min(plan.content.maxFileBytes, plan.limits.maxFileBytes),
      restrictedContentApproved: plan.restricted,
    },
    counts,
    parts,
    contentNotReproduced: [...unsupported].sort(),
    items: manifestItems(ledger, files, issues, issuePath),
    documents: [...written],
  };
  const manifestEntry = await write('manifest.json', `${JSON.stringify(manifest, null, 2)}\n`);

  const attachments = [...files.values()].flat();
  const sums = [
    ...written.map((entry) => `${entry.sha256}  ${entry.path}`),
    ...attachments.map((file) => `${file.sha256 ?? ''}  ${file.path}`),
  ];
  await write('SHA256SUMS', `${sums.join('\n')}\n`);

  const folder = `evidlix-${slug(plan.handover.title)}`;
  const zips = Array.from({ length: parts }, (_, index): PackagePart => {
    const entries: ZipEntry[] = attachments
      .filter((file) => file.part === index + 1)
      .map((file) => ({
        path: file.path,
        data: file.blob as Blob,
        crc32: file.crc32,
        size: file.size,
        storedSize: file.size,
        method: 'store',
      }));
    const all = index === 0 ? [...documents, ...entries] : entries;
    return {
      name: parts > 1 ? `${folder}-part-${index + 1}-of-${parts}.zip` : `${folder}.zip`,
      blob: buildZip(
        all.map((entry) => ({ ...entry, path: `${folder}/${entry.path}` })),
        now,
      ),
    };
  });

  return {
    state,
    counts,
    ledger,
    parts: zips,
    manifestSha256: manifestEntry.sha256,
    internalReport: new Blob([internalReport(ledger)], { type: 'text/csv' }),
    createdAt: now.getTime(),
  };
}

/** Gives every file a unique path and spreads files over parts in order. */
function placeFiles(issues: readonly IssueRecord[], partBytes: number) {
  const files = new Map<string, PlacedFile[]>();
  let part = 1;
  let used = 0;
  for (const issue of issues) {
    const placed: PlacedFile[] = [];
    for (const file of issue.files) {
      if (file.state !== 'done') continue;
      if (used > 0 && used + file.size > partBytes) {
        part += 1;
        used = 0;
      }
      used += file.size;
      // The attachment ID keeps identical names apart on every file system.
      const path = `attachments/${safeSegment(issue.key)}/${file.id}-${safeSegment(file.filename)}`;
      placed.push({ ...file, path, part });
    }
    files.set(issue.id, placed);
  }
  return { files, parts: part };
}

/**
 * The public ledger. Withheld entries carry a reason but no name, size or ID,
 * because those details could reveal what was deliberately kept back.
 */
function manifestItems(
  ledger: readonly LedgerItem[],
  files: ReadonlyMap<string, PlacedFile[]>,
  issues: readonly IssueRecord[],
  issuePath: (issue: IssueRecord) => string,
) {
  const placed = new Map([...files.values()].flat().map((file) => [file.id, file]));
  const pages = new Map(issues.map((issue) => [issue.key, issuePath(issue)]));
  return ledger.map((item) => {
    if (item.status !== 'COMPLETE') {
      return {
        type: item.type,
        status: item.status,
        issueKey: item.type === 'issue' ? null : item.issueKey,
        ...(item.type === 'field' ? { fieldId: item.id } : {}),
        reason: item.reason,
        description: item.reason ? REASONS[item.reason] : null,
      };
    }
    const common = { type: item.type, status: item.status, issueKey: item.issueKey, id: item.id };
    const file = item.type === 'attachment' ? placed.get(item.id ?? '') : undefined;
    if (!file) return { ...common, path: pages.get(item.issueKey ?? '') };
    return {
      ...common,
      name: file.filename,
      mediaType: file.mimeType,
      created: file.created,
      path: file.path,
      part: file.part,
      bytes: file.size,
      sha256: file.sha256,
    };
  });
}

function summaryCsv(plan: ExportPlan, issues: readonly IssueRecord[]): string {
  const { includeComments, includeAttachments } = plan.content;
  return csv([
    [
      'Key',
      ...plan.fields.map((field) => field.name),
      ...(includeComments ? ['Comments included', 'Comments withheld'] : []),
      ...(includeAttachments ? ['Files included', 'Files not included'] : []),
    ],
    ...issues.map((issue) => [
      issue.key,
      ...plan.fields.map((field) => formatField(field, issue.fields[field.id]).text),
      ...(includeComments
        ? [issue.commentsFailed ? 'Unavailable' : issue.comments.length, issue.commentLedger.length]
        : []),
      ...(includeAttachments
        ? [
            issue.files.filter((file) => file.state === 'done').length,
            issue.files.filter((file) => file.state !== 'done').length,
          ]
        : []),
    ]),
  ]);
}

function internalReport(ledger: readonly LedgerItem[]): string {
  return csv([
    ['INTERNAL: do not send this file to the recipient'],
    ['Type', 'Status', 'Work item', 'ID', 'Name', 'Size (bytes)', 'Reason'],
    ...ledger
      .filter((item) => item.status !== 'COMPLETE')
      .map((item) => [
        item.type,
        item.status,
        item.issueKey ?? '',
        item.id ?? '',
        item.name ?? '',
        item.size ?? '',
        item.reason ? REASONS[item.reason] : '',
      ]),
  ]);
}

function base64(hex: string): string {
  const bytes = hex.match(/../g)?.map((pair) => parseInt(pair, 16)) ?? [];
  return btoa(String.fromCharCode(...bytes));
}
