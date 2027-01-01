import type { FileMeta, Reason } from './model';

export interface RawComment {
  id: string;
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

interface MediaRefs {
  ids: Set<string>;
  names: Set<string>;
  /** Embedded media nodes that carry neither a link nor a file name. */
  unresolved: boolean;
}

const ATTACHMENT_LINK =
  /\/(?:rest\/api\/\d+\/attachment\/(?:content|thumbnail)|secure\/(?:attachment|thumbnail))\/(\d+)/g;

export function mediaReferences(comment: Pick<RawComment, 'body' | 'renderedBody'>): MediaRefs {
  const ids = new Set<string>();
  const names = new Set<string>();
  for (const match of (comment.renderedBody ?? '').matchAll(ATTACHMENT_LINK)) ids.add(match[1]);

  let nodes = 0;
  const visit = (node: unknown, depth: number) => {
    if (typeof node !== 'object' || node === null || depth > 60) return;
    const { type, attrs, content } = node as {
      type?: string;
      attrs?: { type?: string; alt?: unknown };
      content?: unknown;
    };
    if ((type === 'media' || type === 'mediaInline') && attrs?.type !== 'external') {
      nodes += 1;
      if (typeof attrs?.alt === 'string' && attrs.alt) names.add(attrs.alt);
    }
    if (Array.isArray(content)) for (const child of content) visit(child, depth + 1);
  };
  visit(comment.body, 0);

  return { ids, names, unresolved: nodes > Math.max(ids.size, names.size) };
}

/**
 * Finds files that arrived through restricted comments.
 *
 * Jira lists such files next to ordinary ones for anybody allowed to see the
 * comment, so exporting the attachment list as is would leak them. If a
 * restricted comment embeds media that cannot be identified, every file not
 * tied to a public comment is withheld.
 */
export function restrictedFiles(
  files: readonly FileMeta[],
  comments: readonly RawComment[],
): Map<string, Reason> {
  const result = new Map<string, Reason>();
  const ids = new Set<string>();
  const names = new Set<string>();
  const publicIds = new Set<string>();
  let uncertain = false;

  for (const comment of comments) {
    const refs = mediaReferences(comment);
    if (commentRestriction(comment) === null) {
      refs.ids.forEach((id) => publicIds.add(id));
    } else {
      refs.ids.forEach((id) => ids.add(id));
      refs.names.forEach((name) => names.add(name));
      uncertain ||= refs.unresolved;
    }
  }

  for (const file of files) {
    if (ids.has(file.id) || names.has(file.filename)) result.set(file.id, 'RESTRICTED_FILE');
    else if (uncertain && !publicIds.has(file.id)) result.set(file.id, 'RESTRICTION_UNCERTAIN');
  }
  return result;
}
