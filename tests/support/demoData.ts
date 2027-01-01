import { bytesOf, doc, type FakeIssue } from './fakeJira';

/** Synthetic project used for browser tests and draft screenshots. */
export function demoProject(): FakeIssue[] {
  const item = (
    n: number,
    summary: string,
    status: string,
    extra: Partial<FakeIssue> = {},
  ): FakeIssue => ({
    id: String(10_000 + n),
    key: `DEMO-${n}`,
    fields: {
      summary,
      description: doc(`Scope and acceptance notes for “${summary}”.`),
      status: { name: status },
      issuetype: { name: 'Story' },
      priority: { name: 'Medium' },
      assignee: { accountId: 'acc-9', displayName: 'Alex Example' },
    },
    ...extra,
  });
  const file = (id: number, filename: string, size: number, mimeType: string) => ({
    id: String(id),
    filename,
    bytes: new Uint8Array(size).fill(id % 251),
    mimeType,
  });
  return [
    item(1, 'Checkout flow for returning customers', 'Done', {
      comments: [
        { id: '201', body: doc('Approved in the review on 3 November.') },
        {
          id: '202',
          body: doc('INTERNAL-MARGIN-NOTE: discuss rates first.'),
          visibility: { type: 'role', value: 'Administrators' },
          renderedBody: '<a href="/rest/api/3/attachment/content/303">rates-internal.xlsx</a>',
        },
      ],
      files: [
        file(301, 'acceptance-report.pdf', 48_000, 'application/pdf'),
        file(302, 'checkout.png', 21_000, 'image/png'),
        { id: '303', filename: 'rates-internal.xlsx', bytes: bytesOf('INTERNAL-RATES') },
      ],
    }),
    item(2, 'Export invoices as PDF', 'Done', {
      files: [file(304, 'invoice-sample.pdf', 64_000, 'application/pdf')],
    }),
    item(3, 'Accessibility fixes for the order form', 'Done', {
      comments: [{ id: '203', body: doc('All findings from the audit are closed.') }],
    }),
    item(4, 'Penetration test findings', 'Done', { security: { id: '1', name: 'Internal only' } }),
    item(5, 'Migrate product images', 'Done', {
      files: [file(305, 'migration-log.csv', 9_000, 'text/csv')],
    }),
    item(6, 'Release checklist for version 2.0', 'In review'),
  ];
}
