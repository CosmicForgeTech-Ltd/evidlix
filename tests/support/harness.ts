import { unzipSync } from 'fflate';
import { LICENSED_LIMITS } from '../../src/shared/limits';
import type { ContentSelection, RestrictedApproval, RunLimits } from '../../src/shared/types';
import { JiraClient } from '../../static/app/src/adapter/jira';
import type { ExportPlan, Scope } from '../../static/app/src/domain/model';
import { inlineDigester } from '../../static/app/src/export/digest';
import { buildPackage, type HandoverPackage } from '../../static/app/src/export/package';
import { ExportRun } from '../../static/app/src/jobs/exportRun';
import { loadPreview } from '../../static/app/src/jobs/preview';
import type { FakeJira } from './fakeJira';

export const ALL: ContentSelection = {
  fields: ['summary', 'description', 'status'],
  includeComments: true,
  includeAttachments: true,
  attachmentExtensions: [],
  maxFileBytes: LICENSED_LIMITS.maxFileBytes,
};
export const NOTHING_RESTRICTED: RestrictedApproval = {
  comments: false,
  attachments: false,
  issues: false,
};
export const NOW = new Date('2026-12-01T12:00:00.000Z');

export function client(fake: FakeJira, waits: number[] = []): JiraClient {
  let clock = Date.now();
  return new JiraClient({
    request: fake.request,
    now: () => clock,
    random: () => 0.5,
    sleep: async (ms) => {
      waits.push(ms);
      clock += ms;
      await Promise.resolve();
    },
  });
}

export interface PlanOptions {
  scope?: Scope;
  content?: Partial<ContentSelection>;
  restricted?: Partial<RestrictedApproval>;
  limits?: Partial<RunLimits>;
  excludedIssues?: string[];
  excludedFiles?: string[];
  title?: string;
}

export async function prepare(fake: FakeJira, options: PlanOptions = {}, jira = client(fake)) {
  const limits = { ...LICENSED_LIMITS, ...options.limits };
  const content = { ...ALL, ...options.content };
  const scope: Scope = options.scope ?? { type: 'jql', jql: 'project = DEMO' };
  const preview = await loadPreview(jira, scope, limits);
  const known = await jira.listFields();
  const plan: ExportPlan = {
    runId: 'run-test-0001',
    startedAt: NOW.toISOString(),
    appVersion: '1.0.0',
    scopeType: scope.type,
    handover: {
      title: options.title ?? 'March handover',
      recipient: 'Example client',
      preparedBy: 'Delivery team',
      note: '',
    },
    content,
    restricted: { ...NOTHING_RESTRICTED, ...options.restricted },
    fields: content.fields.map((id) => known.find((field) => field.id === id)!),
    limits,
    preview,
    excludedIssueIds: new Set(options.excludedIssues),
    excludedFileIds: new Set(options.excludedFiles),
  };
  return { plan, run: new ExportRun(plan, jira, inlineDigester) };
}

export interface ManifestItem {
  type: string;
  status: string;
  issueKey: string | null;
  id?: string;
  reason?: string;
  path?: string;
  sha256?: string;
  bytes?: number;
}
export interface Manifest {
  run: { state: string };
  counts: Record<string, number>;
  items: ManifestItem[];
  documents: { path: string; sha256: string; bytes: number }[];
  parts: number;
}

export async function open(pkg: HandoverPackage) {
  const files = new Map<string, Uint8Array>();
  for (const part of pkg.parts) {
    const entries = unzipSync(new Uint8Array(await part.blob.arrayBuffer()));
    for (const [path, data] of Object.entries(entries)) {
      files.set(path.slice(path.indexOf('/') + 1), data);
    }
  }
  const text = (path: string) => {
    const data = files.get(path);
    if (!data) throw new Error(`missing ${path}`);
    return new TextDecoder('utf-8', { ignoreBOM: true }).decode(data);
  };
  const everything = () =>
    [...files.entries()]
      .map(
        ([path, data]) =>
          `${path}\n${new TextDecoder('latin1').decode(data)}\n${new TextDecoder().decode(data)}`,
      )
      .join('\n');
  return { files, text, everything, manifest: JSON.parse(text('manifest.json')) as Manifest };
}

export async function exportAll(fake: FakeJira, options: PlanOptions = {}) {
  const { plan, run } = await prepare(fake, options);
  await run.run();
  const pkg = await buildPackage(plan, run.issues, inlineDigester, NOW);
  return { plan, run, pkg, ...(await open(pkg)) };
}
