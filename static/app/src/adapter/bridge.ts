import { invoke, requestJira, view } from '@forge/bridge';
import { EvidlixError, type Result } from '../../../../src/shared/errors';
import type { Api, ApiName } from '../../../../src/shared/types';
import { JiraClient } from './jira';

/** Calls the Evidlix backend and turns its error envelope into an exception. */
export async function call<K extends ApiName>(
  name: K,
  ...args: Api[K]['in'] extends undefined ? [] : [Api[K]['in']]
): Promise<Api[K]['out']> {
  let result: Result<Api[K]['out']>;
  try {
    const response = await invoke(name, args[0] as Record<string, unknown>);
    result = response as Result<Api[K]['out']>;
  } catch {
    throw new EvidlixError('PROVIDER_UNAVAILABLE', 'Evidlix did not respond. Try again shortly.');
  }
  if (!result.ok) {
    const { code, message, ...extra } = result.error;
    throw new EvidlixError(code, message, extra);
  }
  return result.data;
}

export const createJira = (onThrottle?: (waitMs: number) => void) =>
  new JiraClient({ request: (path, init) => requestJira(path, init), onThrottle });

export interface Launch {
  admin: boolean;
  /** Selection handed over by the issue navigator, if that is where we started. */
  jql: string;
  issueKeys: string[];
}

export async function launch(): Promise<Launch> {
  void view.theme.enable();
  const context = await view.getContext();
  const extension = context.extension as { type?: string; jql?: unknown; issueKeys?: unknown };
  const keys = extension.issueKeys;
  const list = Array.isArray(keys) ? keys : typeof keys === 'string' ? keys.split(/[\s,]+/) : [];
  return {
    admin: extension.type === 'jira:adminPage' || context.moduleKey === 'evidlix-admin-page',
    jql: typeof extension.jql === 'string' ? extension.jql : '',
    issueKeys: list.filter((key): key is string => typeof key === 'string' && key !== ''),
  };
}

export const asError = (error: unknown): EvidlixError =>
  error instanceof EvidlixError
    ? error
    : new EvidlixError('PROVIDER_UNAVAILABLE', 'Something went wrong. Try again.');
