import type { JiraField } from '../domain/model';
import { adfToHtml, adfToText, paragraphs, type RenderContext } from './adf';
import { html, utc } from './escape';

export interface FieldOutput {
  text: string | number;
  html: string;
}

const EMPTY: FieldOutput = { text: '', html: '<span class="note">Empty</span>' };

/**
 * Formats a Jira field value. Only known, human-readable properties are read:
 * account IDs, email addresses and avatar links are never copied.
 */
export function formatField(
  field: JiraField,
  value: unknown,
  context: RenderContext = {},
): FieldOutput {
  if (value === null || value === undefined || value === '') return EMPTY;
  if (isDocument(value)) {
    const text = adfToText(value);
    return text ? { text, html: adfToHtml(value, context) } : EMPTY;
  }
  if (typeof value === 'number') return { text: value, html: html(String(value)) };
  if (typeof value === 'string' && field.type !== 'datetime') {
    return { text: value, html: paragraphs(value) };
  }
  const text = plain(value, field, context);
  return text === '' ? EMPTY : { text, html: html(text).replace(/\n/g, '<br>') };
}

function isDocument(value: unknown): boolean {
  return (
    typeof value === 'object' && value !== null && (value as { type?: unknown }).type === 'doc'
  );
}

function plain(value: unknown, field: JiraField, context: RenderContext): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return field.type === 'datetime' ? utc(value) : value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) {
    return value
      .map((item) => plain(item, field, context))
      .filter(Boolean)
      .join(', ');
  }
  const object = value as Record<string, unknown>;
  // Time tracking is the one system object without a name.
  if (field.type === 'timetracking') {
    return [
      ['Original estimate', object.originalEstimate],
      ['Remaining', object.remainingEstimate],
      ['Logged', object.timeSpent],
    ]
      .filter(([, amount]) => typeof amount === 'string')
      .map(([label, amount]) => `${String(label)}: ${String(amount)}`)
      .join(', ');
  }
  if (typeof object.percent === 'number') return `${object.percent}%`;
  if (field.type === 'progress')
    return `${Number(object.progress ?? 0)} of ${Number(object.total ?? 0)}`;
  for (const key of ['displayName', 'value', 'name', 'title'] as const) {
    if (typeof object[key] === 'string' || typeof object[key] === 'number') {
      const child = object.child as Record<string, unknown> | undefined;
      const nested = child && typeof child.value === 'string' ? ` / ${child.value}` : '';
      return `${String(object[key])}${nested}`;
    }
  }
  // Parents and other linked work items: their own content was never approved.
  if (typeof object.key === 'string') return object.key;
  context.onUnsupported?.(`field "${field.name}"`);
  return '[Value cannot be shown outside Jira]';
}
