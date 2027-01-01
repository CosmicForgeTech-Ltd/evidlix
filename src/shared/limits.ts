import type { RunLimits } from './types';

const MB = 1024 * 1024;

/**
 * Upper bounds for one export. Everything is held in the browser, so these are
 * memory bounds first and commercial bounds second.
 */
export const LICENSED_LIMITS: RunLimits = {
  maxIssues: 2000,
  maxFiles: 5000,
  maxFileBytes: 50 * MB,
  maxTotalBytes: 1024 * MB,
  partBytes: 250 * MB,
};

/** Available without a subscription, so the workflow can be tried end to end. */
export const PREVIEW_LIMITS: RunLimits = {
  maxIssues: 10,
  maxFiles: 10,
  maxFileBytes: 5 * MB,
  maxTotalBytes: 25 * MB,
  partBytes: 25 * MB,
};

export const MAX_PRESETS_PER_USER = 50;
export const MAX_HISTORY_ROWS = 100;
export const DEFAULT_RETENTION_DAYS = 90;
/** Unused presets expire so that data of departed users does not accumulate. */
export const PRESET_TTL_DAYS = 365;
/** A run still marked RUNNING after this long lost its browser session. */
export const STALE_RUN_MS = 6 * 60 * 60 * 1000;
