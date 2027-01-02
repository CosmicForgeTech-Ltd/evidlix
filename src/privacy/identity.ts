import { createHash, randomBytes } from 'node:crypto';
import { EvidlixError } from '../shared/errors';

export interface InvocationContext {
  accountId?: string;
  accountType?: string;
  cloudId?: string;
  installContext?: string;
  environmentType?: string;
  license?: unknown;
}

/**
 * Storage namespace for the invoking user.
 *
 * Only a one-way hash, salted with the site ID, is persisted, so the app stores no Atlassian
 * account IDs. The identity comes from the platform context and never from the
 * payload. Forge separately isolates storage per installation.
 */
export function ownerKey(context: InvocationContext): string {
  const { accountId, accountType } = context;
  const tenant = context.cloudId ?? context.installContext;
  if (!accountId || accountId === 'unknown' || !tenant) {
    throw new EvidlixError('AUTH_REQUIRED', 'Sign in to Jira to use Evidlix.');
  }
  if (accountType !== undefined && accountType !== 'licensed') {
    throw new EvidlixError('FORBIDDEN', 'Evidlix is available to licensed Jira users only.');
  }
  return createHash('sha256').update(`evidlix\n${tenant}\n${accountId}`).digest('hex').slice(0, 40);
}

export function randomId(): string {
  return randomBytes(12).toString('hex');
}

/** Review codes are secrets, so only their hash is stored. */
export const newReviewCode = () => randomBytes(16).toString('hex');
export const reviewHash = (code: string, context: InvocationContext) =>
  createHash('sha256')
    .update(`evidlix-review\n${context.cloudId ?? context.installContext}\n${code}`)
    .digest('hex');
