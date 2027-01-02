import { EvidlixError } from '../../../../src/shared/errors';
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
import { verifyArchives } from './verify';
import { buildZip, END_SIZE, entryOverhead, type ZipEntry } from './zip';

export const MANIFEST_FORMAT = 'evidlix-manifest/1';

export interface PackagePart {
  name: string;
  blob: Blob;
}

export interface HandoverPackage {
  state: FinalState;
  counts: RunCounts;
  largestFileBytes: number;
  ledger: LedgerItem[];
  parts: PackagePart[];
  manifestSha256: string;
  /** For the preparer only: names and sizes of everything that was left out. */
  internalReport: Blob;
  createdAt: number;
}

interface Document {
  path: string;
  bytes: number;
  sha256: string;
  entry: ZipEntry;
}

/**
 * Turns collected work into ZIP files, an index, a manifest and checksums.
 *
 * Pages are rendered before anything is counted, because only rendering shows
 * what cannot be reproduced. The state, counts, first page, spreadsheet,
 * manifest and history are then all derived from that one final ledger.
 */
export async function buildPackage(
  plan: ExportPlan,
  records: readonly IssueRecord[],
  digester: Digester,
  now: Date,
): Promise<HandoverPackage> {
  const issues = records
    .filter((issue) => issue.state === 'done')
    .sort((a, b) => compareKeys(a.key, b.key));
  const issuePath = (issue: IssueRecord) => `issues/${safeSegment(issue.key)}.html`;
  const folder = `evidlix-${slug(plan.handover.title)}`;
  const styleHash = `sha256-${base64((await digestBytes(new TextEncoder().encode(STYLE))).sha256)}`;
  const finishedAt = now.toISOString();

  const pack = async (path: string, text: string): Promise<Document> => {
    const { data, crc32, size, sha256 } = await digester.text(text);
    const entry: ZipEntry = {
      path: `${folder}/${path}`,
      data,
      crc32,
      size,
      storedSize: data.length,
      method: 'deflate',
    };
    return { path, bytes: size, sha256, entry };
  };

  const files = nameFiles(issues);
  const links: string[][] = [];
  const unsupported = new Set<string>();
  const notReproduced: LedgerItem[] = [];
  const pages: Document[] = [];
  for (const issue of issues) {
    const seen = new Set<string>();
    const body = issuePage(plan, issue, files.get(issue.id) ?? [], {
      within: ({ type, id, name }) => {
        let reported = false;
        return {
          onLink: (url) => {
            if (!seen.has(url)) links.push([issue.key, url]);
            seen.add(url);
          },
          onUnsupported: (what) => {
            unsupported.add(what);
            if (reported) return;
            reported = true;
            notReproduced.push({
              type: 'content',
              status: 'FAILED',
              reason: 'CONTENT_NOT_REPRODUCED',
              issueKey: issue.key,
              id,
              name: name ?? type,
              size: null,
            });
          },
        };
      },
    });
    pages.push(await pack(issuePath(issue), page(issue.key, body, styleHash)));
  }

  const ledger = buildLedger(plan, records, notReproduced);
  const state = finalState(plan, ledger);
  const counts = countLedger(ledger);

  pages.push(await pack('summary.csv', summaryCsv(plan, issues, notReproduced)));
  if (links.length > 0) {
    pages.push(await pack('links.csv', csv([['Work item', 'Link (not downloaded)'], ...links])));
  }

  /** The documents that say how many parts there are, for a given distribution. */
  const describe = async (parts: number): Promise<Document[]> => {
    const index = await pack(
      'index.html',
      page(
        plan.handover.title,
        indexPage({ plan, state, counts, ledger, issues, parts, finishedAt, issuePath }),
        styleHash,
      ),
    );
    const documents = [index, ...pages];
    const manifest = await pack(
      'manifest.json',
      `${JSON.stringify(
        {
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
          documents: documents.map(({ path, bytes, sha256 }) => ({ path, bytes, sha256 })),
        },
        null,
        2,
      )}\n`,
    );
    const sums = [
      ...[...documents, manifest].map((entry) => `${entry.sha256}  ${entry.path}`),
      ...attachments.map((file) => `${file.sha256 ?? ''}  ${file.path}`),
    ];
    return [...documents, manifest, await pack('SHA256SUMS', `${sums.join('\n')}\n`)];
  };

  const attachments = [...files.values()].flat();
  const entryOf = (file: PlacedFile): ZipEntry => ({
    path: `${folder}/${file.path}`,
    data: file.blob as Blob,
    crc32: file.crc32,
    size: file.size,
    storedSize: file.size,
    method: 'store',
  });

  // Files fill the space that the documents leave in the first part. Their
  // size depends a little on the distribution itself, so check and repeat.
  let documents: Document[] = [];
  let parts = 1;
  let reserved = pages.reduce((sum, { entry }) => sum + entryOverhead(entry), 0);
  for (let round = 0; ; round += 1) {
    parts = spread(attachments, entryOf, reserved, plan.limits.partBytes);
    documents = await describe(parts);
    const actual = documents.reduce((sum, { entry }) => sum + entryOverhead(entry), 0);
    const first = attachments
      .filter((file) => file.part === 1)
      .reduce((sum, file) => sum + entryOverhead(entryOf(file)), actual + END_SIZE);
    if (first <= plan.limits.partBytes) break;
    if (round >= 3 || actual + END_SIZE > plan.limits.partBytes) throw tooLarge();
    // A little extra room, so that one more digit somewhere cannot undo it.
    reserved = actual + 1024;
  }
  if (parts > plan.limits.maxParts) throw tooLarge();

  const zips = Array.from({ length: parts }, (_, index): PackagePart => {
    const entries = attachments.filter((file) => file.part === index + 1).map(entryOf);
    return {
      name: parts > 1 ? `${folder}-part-${index + 1}-of-${parts}.zip` : `${folder}.zip`,
      blob: buildZip(
        index === 0 ? [...documents.map(({ entry }) => entry), ...entries] : entries,
        now,
      ),
    };
  });

  const expected = new Map(
    [...documents, ...attachments.map((file) => ({ ...file, bytes: file.size }))].map(
      ({ path, bytes, sha256 }) => [`${folder}/${path}`, { bytes, sha256: sha256 ?? '' }],
    ),
  );
  if (expected.size !== documents.length + attachments.length) {
    throw new Error('two package files have the same path');
  }
  await verifyArchives(
    zips.map((zip) => zip.blob),
    expected,
    plan.limits.partBytes,
    digester,
  );

  return {
    state,
    counts,
    largestFileBytes: attachments.reduce((largest, file) => Math.max(largest, file.size), 0),
    ledger,
    parts: zips,
    manifestSha256: documents.find(({ path }) => path === 'manifest.json')?.sha256 ?? '',
    internalReport: new Blob([internalReport(ledger)], { type: 'text/csv' }),
    createdAt: now.getTime(),
  };
}

const tooLarge = () =>
  new EvidlixError(
    'LIMIT_REACHED',
    'The package does not fit into the allowed number and size of ZIP files. Select fewer work items, fields or files.',
  );

/** Gives every file a unique path. */
function nameFiles(issues: readonly IssueRecord[]): Map<string, PlacedFile[]> {
  return new Map(
    issues.map((issue) => [
      issue.id,
      issue.files
        .filter((file) => file.state === 'done')
        .map((file) => ({
          ...file,
          // The attachment ID keeps identical names apart on every file system.
          path: `attachments/${safeSegment(issue.key)}/${file.id}-${safeSegment(file.filename)}`,
          part: 1,
        })),
    ]),
  );
}

/** Assigns files to parts in order, counting everything a ZIP file adds. */
function spread(
  files: readonly PlacedFile[],
  entryOf: (file: PlacedFile) => ZipEntry,
  reserved: number,
  partBytes: number,
): number {
  let part = 1;
  let used = reserved + END_SIZE;
  for (const file of files) {
    const size = entryOverhead(entryOf(file));
    if (used + size > partBytes) {
      if (size + END_SIZE > partBytes) throw tooLarge();
      part += 1;
      used = END_SIZE;
    }
    used += size;
    file.part = part;
  }
  return part;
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
  const placed = new Map(
    issues.flatMap((issue) =>
      (files.get(issue.id) ?? []).map((file) => [`${issue.key} ${file.id}`, file]),
    ),
  );
  const pages = new Map(issues.map((issue) => [issue.key, issuePath(issue)]));
  return ledger.map((item) => {
    if (item.status !== 'COMPLETE') {
      return {
        type: item.type,
        status: item.status,
        issueKey: item.type === 'issue' ? null : item.issueKey,
        ...(item.type === 'field' ? { fieldId: item.id } : {}),
        // Part of something that is included, so its ID gives nothing away.
        ...(item.type === 'content' ? { id: item.id } : {}),
        reason: item.reason,
        description: item.reason ? REASONS[item.reason] : null,
      };
    }
    const common = { type: item.type, status: item.status, issueKey: item.issueKey, id: item.id };
    const file = item.type === 'attachment' ? placed.get(`${item.issueKey} ${item.id}`) : undefined;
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

function summaryCsv(
  plan: ExportPlan,
  issues: readonly IssueRecord[],
  notReproduced: readonly LedgerItem[],
): string {
  const { includeComments, includeAttachments } = plan.content;
  return csv([
    [
      'Key',
      ...plan.fields.map((field) => field.name),
      ...(includeComments ? ['Comments included', 'Comments withheld'] : []),
      ...(includeAttachments ? ['Files included', 'Files not included'] : []),
      'Fields and comments with content not shown',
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
      notReproduced.filter((item) => item.issueKey === issue.key).length,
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
