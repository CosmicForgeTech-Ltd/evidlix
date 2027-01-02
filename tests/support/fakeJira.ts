/**
 * A synthetic Jira for tests. It implements the documented behaviour of the
 * endpoints Evidlix calls, including permission filtering and silent omission
 * by bulkfetch. It never ships with the app and contains no real data.
 */
export interface FakeComment {
  id: string;
  author?: string;
  body: unknown;
  created?: string;
  updated?: string;
  renderedBody?: string;
  visibility?: { type: string; value: string };
  jsdPublic?: boolean;
  parentId?: string;
  /** Only these users may see it. */
  onlyFor?: string[];
}

export interface FakeFile {
  id: string;
  filename: string;
  bytes: Uint8Array<ArrayBuffer>;
  mimeType?: string;
  created?: string;
  onlyFor?: string[];
  /** Size Jira reports, when it should differ from the real one. */
  reportedSize?: number;
  /** Still listed on the work item, but no longer readable itself. */
  contentDenied?: boolean;
}

export interface FakeIssue {
  id: string;
  key: string;
  fields: Record<string, unknown>;
  updated?: string;
  security?: { id: string; name: string };
  onlyFor?: string[];
  formerKeys?: string[];
  comments?: FakeComment[];
  files?: FakeFile[];
}

export interface FakeResponse {
  status: number;
  headers: Record<string, string>;
  body: Uint8Array<ArrayBuffer>;
  binary: boolean;
}

export interface Call {
  method: string;
  path: string;
  body: Record<string, unknown> | null;
}

export type Fault = (call: Call, count: number) => Partial<FakeResponse> | 'network' | undefined;

const json = (
  status: number,
  value: unknown,
  headers: Record<string, string> = {},
): FakeResponse => ({
  status,
  headers: { 'content-type': 'application/json', ...headers },
  body: new TextEncoder().encode(JSON.stringify(value)),
  binary: false,
});

export class FakeJira {
  user = 'alice';
  admin = false;
  signedOut = false;
  fault: Fault | null = null;
  /** Runs before each call, so tests can change data mid-export. */
  before: ((call: Call) => void) | null = null;
  searchPageSize = 5000;
  calls: Call[] = [];
  filters = [
    {
      id: '10001',
      name: 'Client delivery',
      jql: 'project = DEMO',
      onlyFor: undefined as string[] | undefined,
    },
  ];
  fields: { id: string; name: string; custom: boolean; schema?: Record<string, string> }[] = [
    { id: 'summary', name: 'Summary', custom: false, schema: { type: 'string' } },
    { id: 'description', name: 'Description', custom: false, schema: { type: 'string' } },
    { id: 'status', name: 'Status', custom: false, schema: { type: 'status' } },
    { id: 'issuetype', name: 'Work type', custom: false, schema: { type: 'issuetype' } },
    { id: 'priority', name: 'Priority', custom: false, schema: { type: 'priority' } },
    { id: 'assignee', name: 'Assignee', custom: false, schema: { type: 'user' } },
    { id: 'created', name: 'Created', custom: false, schema: { type: 'datetime' } },
    { id: 'duedate', name: 'Due date', custom: false, schema: { type: 'date' } },
    { id: 'labels', name: 'Labels', custom: false, schema: { type: 'array', items: 'string' } },
    { id: 'comment', name: 'Comment', custom: false, schema: { type: 'comments-page' } },
    { id: 'attachment', name: 'Attachment', custom: false, schema: { type: 'array' } },
    { id: 'customfield_10010', name: 'Acceptance notes', custom: true, schema: { type: 'string' } },
    { id: 'customfield_10020', name: 'Budget', custom: true, schema: { type: 'number' } },
  ];

  constructor(public issues: FakeIssue[]) {}

  private visible(item: { onlyFor?: string[] }): boolean {
    return !item.onlyFor || item.onlyFor.includes(this.user);
  }

  private raw(issue: FakeIssue, wanted: string[]) {
    const all: Record<string, unknown> = {
      ...issue.fields,
      updated: issue.updated ?? '2026-11-02T09:00:00.000+0000',
      security: issue.security ?? null,
      attachment: (issue.files ?? [])
        .filter((file) => this.visible(file))
        .map((file) => ({
          id: file.id,
          filename: file.filename,
          size: file.reportedSize ?? file.bytes.length,
          mimeType: file.mimeType ?? 'application/octet-stream',
          created: file.created ?? '2026-11-01T10:00:00.000+0000',
          author: {
            accountId: 'acc-1',
            displayName: 'Alex Example',
            emailAddress: 'alex@example.invalid',
          },
        })),
    };
    return {
      id: issue.id,
      key: issue.key,
      fields: Object.fromEntries(wanted.filter((id) => id in all).map((id) => [id, all[id]])),
    };
  }

  private comment(
    { onlyFor: _onlyFor, renderedBody, author, ...comment }: FakeComment,
    rendered: boolean,
  ) {
    return {
      created: '2026-11-01T10:00:00.000+0000',
      updated: '2026-11-01T10:00:00.000+0000',
      jsdPublic: true,
      ...comment,
      author: { accountId: 'acc-2', displayName: author ?? 'Sam Example' },
      ...(rendered ? { renderedBody: renderedBody ?? '' } : {}),
    };
  }

  handle(method: string, path: string, rawBody: string | null): FakeResponse | 'network' {
    const body = rawBody ? (JSON.parse(rawBody) as Record<string, unknown>) : null;
    const call: Call = { method, path, body };
    this.calls.push(call);
    this.before?.(call);
    const fault = this.fault?.(call, this.calls.length);
    if (fault === 'network') return 'network';
    if (fault) return { ...json(500, {}), ...fault };
    if (this.signedOut) return json(401, {});

    const url = new URL(path, 'https://jira.invalid');
    const visible = this.issues.filter((issue) => this.visible(issue));

    if (method === 'GET' && url.pathname === '/rest/api/3/field') return json(200, this.fields);
    if (method === 'GET' && url.pathname === '/rest/api/3/filter/search') {
      const name = (url.searchParams.get('filterName') ?? '').toLowerCase();
      return json(200, {
        values: this.filters.filter((f) => this.visible(f) && f.name.toLowerCase().includes(name)),
      });
    }
    if (method === 'POST' && url.pathname === '/rest/api/3/search/approximate-count') {
      return json(200, { count: this.match(String(body?.jql), visible)?.length ?? 0 });
    }
    if (method === 'POST' && url.pathname === '/rest/api/3/search/jql') {
      const found = this.match(String(body?.jql), visible);
      if (!found)
        return json(400, { errorMessages: ["Error in the JQL Query: 'oops' is not valid."] });
      const start = Number(body?.nextPageToken ?? 0);
      const size = Math.min(Number(body?.maxResults ?? 50), this.searchPageSize);
      const end = start + size;
      return json(200, {
        issues: found.slice(start, end).map(({ id }) => ({ id })),
        isLast: end >= found.length,
        ...(end < found.length ? { nextPageToken: String(end) } : {}),
      });
    }
    if (method === 'POST' && url.pathname === '/rest/api/3/issue/bulkfetch') {
      const wanted = body?.issueIdsOrKeys as string[];
      const fields = body?.fields as string[];
      if (wanted.length > 100) return json(400, { errorMessages: ['Too many issues.'] });
      // Like Jira: unknown or hidden issues are left out without an error.
      const found = visible.filter((issue) =>
        [issue.id, issue.key, ...(issue.formerKeys ?? [])].some((ref) => wanted.includes(ref)),
      );
      return json(200, { issues: found.map((issue) => this.raw(issue, fields)), issueErrors: [] });
    }
    const comments = /^\/rest\/api\/3\/issue\/(\d+)\/comment$/.exec(url.pathname);
    if (method === 'GET' && comments) {
      const issue = visible.find(({ id }) => id === comments[1]);
      if (!issue) return json(404, { errorMessages: ['Issue does not exist.'] });
      const list = (issue.comments ?? []).filter((comment) => this.visible(comment));
      const startAt = Number(url.searchParams.get('startAt'));
      const rendered = url.searchParams.get('expand') === 'renderedBody';
      return json(200, {
        startAt,
        total: list.length,
        comments: list
          .slice(startAt, startAt + Number(url.searchParams.get('maxResults')))
          .map((comment) => this.comment(comment, rendered)),
      });
    }
    if (method === 'POST' && url.pathname === '/rest/api/3/comment/list') {
      const ids = (body?.ids as number[]).map(String);
      if (ids.length > 1000 || ids.length === 0) return json(400, {});
      const values = visible
        .flatMap((issue) => issue.comments ?? [])
        .filter((comment) => this.visible(comment) && ids.includes(comment.id))
        .map((comment) => this.comment(comment, false));
      return json(200, { values, total: values.length, isLast: true });
    }
    const attachment = /^\/rest\/api\/3\/attachment\/(\d+)$/.exec(url.pathname);
    if (method === 'GET' && attachment) {
      const file = visible
        .flatMap((issue) => issue.files ?? [])
        .find(({ id }) => id === attachment[1]);
      return file && this.visible(file) && !file.contentDenied
        ? json(200, { id: Number(file.id), filename: file.filename, size: file.bytes.length })
        : json(404, { errorMessages: ['Not found.'] });
    }
    const content = /^\/rest\/api\/3\/attachment\/content\/(\d+)$/.exec(url.pathname);
    if (method === 'GET' && content) {
      const file = visible
        .flatMap((issue) => issue.files ?? [])
        .find(({ id }) => id === content[1]);
      if (!file || !this.visible(file) || file.contentDenied)
        return json(404, { errorMessages: ['Not found.'] });
      return {
        status: 200,
        headers: { 'content-type': file.mimeType ?? 'application/octet-stream' },
        body: file.bytes,
        binary: true,
      };
    }
    return json(404, { errorMessages: [`Unexpected call: ${method} ${path}`] });
  }

  private match(jql: string, issues: FakeIssue[]): FakeIssue[] | null {
    if (jql.includes('oops')) return null;
    const project = /project\s*=\s*([A-Z0-9]+)/.exec(jql)?.[1];
    return project ? issues.filter((issue) => issue.key.startsWith(`${project}-`)) : issues;
  }

  /** The same signature as `requestJira` from @forge/bridge. */
  request = async (path: string, init?: RequestInit): Promise<Response> => {
    await Promise.resolve();
    const result = this.handle(init?.method ?? 'GET', path, (init?.body as string) ?? null);
    if (result === 'network') throw new TypeError('network');
    return new Response(result.body, { status: result.status, headers: result.headers });
  };
}

export const doc = (...text: string[]) => ({
  type: 'doc',
  version: 1,
  content: text.map((value) => ({ type: 'paragraph', content: [{ type: 'text', text: value }] })),
});

export const bytesOf = (text: string) => new TextEncoder().encode(text);

/** Plain issues for volume tests: predictable, with one comment and one file each. */
export function manyIssues(count: number, fileBytes = 64): FakeIssue[] {
  return Array.from({ length: count }, (_, index) => {
    const n = index + 1;
    return {
      id: String(100_000 + n),
      key: `DEMO-${n}`,
      fields: { summary: `Synthetic item ${n}`, status: { name: 'Done' } },
      comments: [{ id: String(500_000 + n), body: doc(`Comment ${n}`) }],
      files: [
        {
          id: String(900_000 + n),
          filename: 'report.txt',
          bytes: new Uint8Array(fileBytes).fill(n % 251),
        },
      ],
    };
  });
}
