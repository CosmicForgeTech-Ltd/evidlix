import { LICENSED_LIMITS, PREVIEW_LIMITS } from '../shared/limits';
import type { Entitlement, PlanState } from '../shared/types';

export interface LicenseLike {
  active?: boolean;
  isEvaluation?: boolean;
  trialEndDate?: string | null;
  subscriptionEndDate?: string | null;
}

/**
 * Derives the plan from the licence Atlassian attaches to the invocation.
 *
 * The licence object is only supplied for paid apps in production (or when a
 * test install uses `forge install --license`). A production invocation without
 * one is treated as unlicensed, never as free.
 */
export function resolveEntitlement(
  license: LicenseLike | undefined,
  environmentType: string | undefined,
  override: string | undefined,
  now: Date = new Date(),
): Entitlement {
  const environment = environmentType?.toUpperCase();
  let state: PlanState;

  if (!license && (environment === 'DEVELOPMENT' || environment === 'STAGING') && override) {
    state = overrideState(override);
  } else if (license) {
    if (license.active === true) {
      state = license.isEvaluation === true ? 'evaluation' : 'active';
    } else {
      const ended = [license.subscriptionEndDate, license.trialEndDate].some(
        (date) => date != null && Date.parse(date) <= now.getTime(),
      );
      state = ended ? 'expired' : 'unlicensed';
    }
  } else {
    state = environment === 'DEVELOPMENT' ? 'development' : 'unlicensed';
  }

  const full = state === 'active' || state === 'evaluation' || state === 'development';
  return {
    state,
    full,
    limits: full ? LICENSED_LIMITS : PREVIEW_LIMITS,
    trialEndDate: license?.trialEndDate ?? null,
    subscriptionEndDate: license?.subscriptionEndDate ?? null,
  };
}

function overrideState(value: string): PlanState {
  switch (value.toLowerCase()) {
    case 'active':
      return 'active';
    case 'trial':
      return 'evaluation';
    case 'expired':
      return 'expired';
    case 'development':
      return 'development';
    default:
      return 'unlicensed';
  }
}
