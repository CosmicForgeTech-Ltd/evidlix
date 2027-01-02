import type { FileMeta, Reason } from './model';

export interface RawComment {
  id: string;
  /** Set on replies, which appear under the comment they answer. */
  parentId?: unknown;
  created?: string;
  updated?: string;
  author?: { displayName?: string };
  body?: unknown;
  renderedBody?: string;
  visibility?: unknown;
  jsdPublic?: unknown;
}

/**
 * Why a comment must be withheld by default, or null when it is public.
 * Anything Jira does not clearly mark as public is treated as restricted.
 */
export function commentRestriction(comment: RawComment): Reason | null {
  if (comment.visibility !== undefined && comment.visibility !== null) return 'RESTRICTED_COMMENT';
  if (comment.jsdPublic === false) return 'INTERNAL_COMMENT';
  if (comment.jsdPublic !== true) return 'RESTRICTION_UNCERTAIN';
  return null;
}

/**
 * Restrictions of a whole thread. A reply can quote or discuss what it answers,
 * so it is never treated as more public than its parent.
 */
export function commentRestrictions(comments: readonly RawComment[]): Map<string, Reason | null> {
  const byId = new Map(comments.map((comment) => [comment.id, comment]));
  const resolve = (comment: RawComment, depth: number): Reason | null => {
    const own = commentRestriction(comment);
    if (own || comment.parentId === undefined || comment.parentId === null) return own;
    const { parentId } = comment;
    const parent =
      typeof parentId === 'string' || typeof parentId === 'number'
        ? byId.get(String(parentId))
        : undefined;
    return parent && depth < 20 ? resolve(parent, depth + 1) : 'RESTRICTION_UNCERTAIN';
  };
  return new Map(comments.map((comment) => [comment.id, resolve(comment, 0)]));
}

/** Everything that decides who may see a comment, and which version it is. */
export const commentMark = (comment: RawComment): string =>
  JSON.stringify([
    comment.updated ?? null,
    comment.visibility ?? null,
    comment.jsdPublic ?? null,
    comment.parentId ?? null,
  ]);

export const fileListMark = (files: readonly FileMeta[]): string =>
  JSON.stringify(files.map(({ id, size, filename }) => [id, size, filename]).sort());

const ATTACHMENT_LINK =
  /\/(?:rest\/api\/\d+\/attachment\/(?:content|thumbnail)|secure\/(?:attachment|thumbnail))\/(\d+)/g;
const MEDIA_ID = /data-media-services-id="([^"]+)"/;
const MAX_DEPTH = 60;

interface MediaRefs {
  /** Attached files this comment certainly refers to. */
  ids: Set<string>;
  /** Names it uses for files without saying which attachment is meant. */
  names: Set<string>;
  /** It refers to something that could be any file. */
  uncertain: boolean;
  text: string;
}

/**
 * Finds the files a comment refers to.
 *
 * The stored text identifies embedded files by a media ID only. Jira's rendered
 * version carries that media ID and the attachment ID on the same element,
 * which makes the link exact.
 */
export function mediaReferences(comment: Pick<RawComment, 'body' | 'renderedBody'>): MediaRefs {
  const ids = new Set<string>();
  const names = new Set<string>();
  const known = new Map<string, string>();
  let text = '';
  let uncertain = false;

  const rendered = typeof comment.renderedBody === 'string' ? comment.renderedBody : '';
  for (const match of rendered.matchAll(ATTACHMENT_LINK)) ids.add(match[1]);
  for (const [tag] of rendered.matchAll(/<[^>]+>/g)) {
    const media = MEDIA_ID.exec(tag)?.[1];
    const attachment = [...tag.matchAll(ATTACHMENT_LINK)][0]?.[1];
    if (media && attachment) known.set(media, attachment);
  }

  const visit = (node: unknown, depth: number) => {
    if (typeof node !== 'object' || node === null || depth > MAX_DEPTH) {
      uncertain = true;
      return;
    }
    const {
      type,
      text: own,
      attrs,
      marks,
      content,
    } = node as {
      type?: unknown;
      text?: unknown;
      attrs?: { type?: unknown; id?: unknown; alt?: unknown };
      marks?: unknown;
      content?: unknown;
    };
    if (typeof own === 'string') text += own;
    else if (type !== 'text') text += '\n';
    if ((type === 'media' || type === 'mediaInline') && attrs?.type !== 'external') {
      if (typeof attrs?.id === 'string' && known.has(attrs.id)) {
        ids.add(known.get(attrs.id) as string);
      } else if (typeof attrs?.alt === 'string' && attrs.alt) names.add(attrs.alt);
      else uncertain = true;
    }
    // Links and smart links to attachments, wherever they appear.
    for (const match of JSON.stringify([attrs ?? null, marks ?? null]).matchAll(ATTACHMENT_LINK)) {
      ids.add(match[1]);
    }
    if (content === undefined) return;
    if (Array.isArray(content)) for (const child of content) visit(child, depth + 1);
    else uncertain = true;
  };
  visit(comment.body, 0);
  return { ids, names, uncertain, text };
}

/**
 * Finds files that arrived through restricted comments.
 *
 * Jira lists such files next to ordinary ones for anybody allowed to see the
 * comment, so exporting the attachment list as is would leak them. Whatever a
 * restricted comment certainly refers to is restricted, even if a public
 * comment shows it too. If a restricted comment might refer to a file, that
 * file is withheld unless a public comment shows it.
 */
export function restrictedFiles(
  files: readonly FileMeta[],
  comments: readonly RawComment[],
): Map<string, Reason> {
  const restrictions = commentRestrictions(comments);
  const restricted = new Set<string>();
  const shown = new Set<string>();
  const names = new Set<string>();
  const texts: string[] = [];
  let anyFile = false;

  for (const comment of comments) {
    const refs = mediaReferences(comment);
    if (restrictions.get(comment.id) === null) {
      refs.ids.forEach((id) => shown.add(id));
      continue;
    }
    refs.ids.forEach((id) => restricted.add(id));
    refs.names.forEach((name) => names.add(name));
    // A name that fits no file may belong to one that was renamed.
    anyFile ||= refs.uncertain || [...refs.names].some((n) => !files.some((f) => f.filename === n));
    texts.push(refs.text.toLowerCase());
  }

  const result = new Map<string, Reason>();
  for (const file of files) {
    const name = file.filename.toLowerCase();
    if (restricted.has(file.id) || names.has(file.filename)) result.set(file.id, 'RESTRICTED_FILE');
    else if (!shown.has(file.id) && (anyFile || texts.some((text) => text.includes(name)))) {
      result.set(file.id, 'RESTRICTION_UNCERTAIN');
    }
  }
  return result;
}
