export const ERROR_CODES = [
  'VALIDATION_FAILED',
  'AUTH_REQUIRED',
  'FORBIDDEN',
  'ENTITLEMENT_REQUIRED',
  'LIMIT_REACHED',
  'RATE_LIMITED',
  'PARTIAL_RESULT',
  'PROVIDER_UNAVAILABLE',
  'CANCELLED',
  'UNKNOWN_DELIVERY_STATE',
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

export interface ErrorInfo {
  code: ErrorCode;
  message: string;
  correlationId?: string;
  /** Form field the error belongs to, when it is a validation problem. */
  field?: string;
  retryAfterMs?: number;
}

/** An error whose message is safe to show to users. */
export class EvidlixError extends Error {
  readonly code: ErrorCode;
  readonly field?: string;
  readonly retryAfterMs?: number;
  correlationId?: string;

  constructor(
    code: ErrorCode,
    message: string,
    extra: { field?: string; retryAfterMs?: number; correlationId?: string } = {},
  ) {
    super(message);
    this.name = 'EvidlixError';
    this.code = code;
    this.field = extra.field;
    this.retryAfterMs = extra.retryAfterMs;
    this.correlationId = extra.correlationId;
  }

  toInfo(): ErrorInfo {
    return {
      code: this.code,
      message: this.message,
      ...(this.field ? { field: this.field } : {}),
      ...(this.retryAfterMs ? { retryAfterMs: this.retryAfterMs } : {}),
      ...(this.correlationId ? { correlationId: this.correlationId } : {}),
    };
  }
}

export type Result<T> = { ok: true; data: T } | { ok: false; error: ErrorInfo };
