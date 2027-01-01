import { html, safeUrl } from './escape';

interface Node {
  type?: string;
  text?: string;
  attrs?: Record<string, unknown>;
  marks?: { type?: string; attrs?: Record<string, unknown> }[];
  content?: Node[];
}

export interface RenderContext {
  /** Receives every external link found; links are listed, never fetched. */
  onLink?: (url: string) => void;
  /** Receives the type of each node that could not be reproduced. */
  onUnsupported?: (type: string) => void;
}

const MAX_DEPTH = 60;
const str = (value: unknown) => (typeof value === 'string' ? value : '');
const isNode = (value: unknown): value is Node => typeof value === 'object' && value !== null;

/**
 * Renders Atlassian Document Format to HTML.
 *
 * Output is assembled only from fixed tags and escaped text, so nothing in a
 * work item can introduce markup, scripts or remote resources.
 */
export function adfToHtml(value: unknown, context: RenderContext = {}): string {
  if (typeof value === 'string') return paragraphs(value);
  if (!isNode(value)) return '';
  return render(value, context, 0);
}

export function paragraphs(text: string): string {
  return text
    .split(/\n{2,}/)
    .filter((part) => part.trim())
    .map((part) => `<p>${html(part).replace(/\n/g, '<br>')}</p>`)
    .join('');
}

function render(node: Node, context: RenderContext, depth: number): string {
  if (depth > MAX_DEPTH) {
    context.onUnsupported?.('content nested too deeply');
    return '<p class="note">[Content nested too deeply to display]</p>';
  }
  const attrs = node.attrs ?? {};
  const inner = () =>
    Array.isArray(node.content)
      ? node.content
          .filter(isNode)
          .map((child) => render(child, context, depth + 1))
          .join('')
      : '';
  const wrap = (tag: string, open = '') => `<${tag}${open}>${inner()}</${tag}>`;

  switch (node.type) {
    case 'doc':
    case 'layoutSection':
    case 'layoutColumn':
    case 'mediaGroup':
    case 'mediaSingle':
    case 'bodiedSyncBlock':
      return inner();
    case 'text':
      return marks(node, context);
    case 'paragraph':
    case 'caption':
      return wrap('p');
    case 'heading': {
      const level = Math.min(6, Math.max(1, Number(attrs.level) || 1) + 2);
      return wrap(`h${level}`);
    }
    case 'bulletList':
      return wrap('ul');
    case 'orderedList': {
      const start = Number(attrs.order);
      return wrap('ol', Number.isInteger(start) && start > 1 ? ` start="${start}"` : '');
    }
    case 'listItem':
      return wrap('li');
    case 'taskList':
    case 'decisionList':
      return wrap('ul', ' class="tasks"');
    case 'taskItem':
      return `<li>${attrs.state === 'DONE' ? '[x]' : '[ ]'} ${inner()}</li>`;
    case 'blockTaskItem':
      return `<li>${attrs.state === 'DONE' ? '[x]' : '[ ]'} ${inner()}</li>`;
    case 'decisionItem':
      return `<li>Decision: ${inner()}</li>`;
    case 'blockquote':
      return wrap('blockquote');
    case 'codeBlock':
      return `<pre><code>${inner()}</code></pre>`;
    case 'panel':
      return wrap('div', ' class="panel"');
    case 'expand':
    case 'nestedExpand':
      return `<div class="panel">${str(attrs.title) ? `<p><strong>${html(str(attrs.title))}</strong></p>` : ''}${inner()}</div>`;
    case 'rule':
      return '<hr>';
    case 'hardBreak':
      return '<br>';
    case 'table':
      return `<div class="scroll"><table><tbody>${inner()}</tbody></table></div>`;
    case 'tableRow':
      return wrap('tr');
    case 'tableHeader':
      return wrap('th', spans(attrs));
    case 'tableCell':
      return wrap('td', spans(attrs));
    case 'mention':
      return html(str(attrs.text) || '@someone');
    case 'emoji':
      return html(str(attrs.text) || str(attrs.shortName));
    case 'date': {
      const time = Number(attrs.timestamp);
      return Number.isFinite(time) && Math.abs(time) < 8.64e15
        ? new Date(time).toISOString().slice(0, 10)
        : '';
    }
    case 'status':
      return `<span class="tag">${html(str(attrs.text))}</span>`;
    case 'inlineCard':
      return link(str(attrs.url), context);
    case 'blockCard':
    case 'embedCard':
      return `<p>${link(str(attrs.url), context)}</p>`;
    case 'media':
      return '<p class="note">[Embedded file: see the files section if it was included]</p>';
    case 'mediaInline':
      return '<span class="note">[Embedded file]</span>';
    default:
      context.onUnsupported?.(str(node.type) || 'unknown');
      return `<div class="note">[Some content cannot be shown outside Jira]</div>${inner()}`;
  }
}

function spans(attrs: Record<string, unknown>): string {
  return (['colspan', 'rowspan'] as const)
    .map((name) => {
      const value = Number(attrs[name]);
      return Number.isInteger(value) && value > 1 && value <= 100 ? ` ${name}="${value}"` : '';
    })
    .join('');
}

function link(url: string, context: RenderContext, label = html(url)): string {
  const safe = safeUrl(url);
  if (!safe) return label;
  context.onLink?.(safe);
  return `<a href="${html(safe)}" rel="noopener noreferrer nofollow">${label}</a>`;
}

const MARK_TAGS: Record<string, string> = {
  strong: 'strong',
  em: 'em',
  code: 'code',
  strike: 's',
  underline: 'u',
};

function marks(node: Node, context: RenderContext): string {
  let out = html(str(node.text));
  for (const mark of node.marks ?? []) {
    const tag = MARK_TAGS[mark.type ?? ''];
    if (tag) out = `<${tag}>${out}</${tag}>`;
    else if (mark.type === 'subsup') {
      const name = mark.attrs?.type === 'sup' ? 'sup' : 'sub';
      out = `<${name}>${out}</${name}>`;
    } else if (mark.type === 'link') out = link(str(mark.attrs?.href), context, out);
  }
  return out;
}

const BLOCKS = new Set([
  'paragraph',
  'heading',
  'listItem',
  'taskItem',
  'decisionItem',
  'codeBlock',
  'tableRow',
  'rule',
  'blockCard',
]);

/** Plain text for spreadsheet cells. */
export function adfToText(value: unknown): string {
  if (typeof value === 'string') return value;
  const walk = (node: Node, depth: number): string => {
    if (depth > MAX_DEPTH) return '';
    const attrs = node.attrs ?? {};
    let out: string;
    switch (node.type) {
      case 'text':
        out = str(node.text);
        break;
      case 'hardBreak':
        return '\n';
      case 'mention':
      case 'emoji':
      case 'status':
        return str(attrs.text) || str(attrs.shortName);
      case 'inlineCard':
      case 'blockCard':
      case 'embedCard':
        out = str(attrs.url);
        break;
      case 'date': {
        const time = Number(attrs.timestamp);
        return Number.isFinite(time) && Math.abs(time) < 8.64e15
          ? new Date(time).toISOString().slice(0, 10)
          : '';
      }
      default:
        out = Array.isArray(node.content)
          ? node.content
              .filter(isNode)
              .map((child) => walk(child, depth + 1))
              .join(node.type === 'tableRow' ? '\t' : '')
          : '';
    }
    return BLOCKS.has(node.type ?? '') ? `${out}\n` : out;
  };
  return isNode(value)
    ? walk(value, 0)
        .replace(/\n{3,}/g, '\n\n')
        .trim()
    : '';
}
