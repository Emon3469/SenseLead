/**
 * Application error hierarchy.
 *
 * Every expected failure is represented by an `AppError` carrying an HTTP status
 * and a stable machine-readable `code`. Anything that is NOT an `AppError` is
 * treated as an unexpected fault by the central error middleware: it is logged
 * with a stack trace and reported to the client as a generic 500 so internal
 * details never leak.
 */
export type ErrorCode =
  | 'BAD_REQUEST'
  | 'VALIDATION_ERROR'
  | 'UNAUTHENTICATED'
  | 'INVALID_CREDENTIALS'
  | 'TOKEN_EXPIRED'
  | 'TOKEN_INVALID'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'DUPLICATE_LEAD'
  | 'UNPROCESSABLE_ENTITY'
  | 'RATE_LIMITED'
  | 'EXTERNAL_SERVICE_ERROR'
  | 'EXTERNAL_SERVICE_TIMEOUT'
  | 'CIRCUIT_OPEN'
  | 'AI_PROVIDER_ERROR'
  | 'AI_OUTPUT_INVALID'
  | 'AI_CONFIDENCE_TOO_LOW'
  | 'AI_APPROVAL_REQUIRED'
  | 'AI_UNGROUNDED'
  | 'PROMPT_INJECTION_DETECTED'
  | 'PII_POLICY_VIOLATION'
  | 'TRANSACTION_FAILED'
  | 'SERVICE_UNAVAILABLE'
  | 'INTERNAL_ERROR';

export interface AppErrorOptions {
  code?: ErrorCode;
  statusCode?: number;
  details?: unknown;
  cause?: unknown;
  /** When false the error message is masked before being sent to the client. */
  expose?: boolean;
  retryable?: boolean;
}

/** Base class for every deliberate, client-facing failure. */
export class AppError extends Error {
  public readonly code: ErrorCode;
  public readonly statusCode: number;
  public readonly details?: unknown;
  public readonly expose: boolean;
  public readonly retryable: boolean;
  public readonly isOperational = true;

  constructor(message: string, options: AppErrorOptions = {}) {
    super(message);
    this.name = new.target.name;
    this.code = options.code ?? 'INTERNAL_ERROR';
    this.statusCode = options.statusCode ?? 500;
    this.details = options.details;
    this.expose = options.expose ?? this.statusCode < 500;
    this.retryable = options.retryable ?? false;
    if (options.cause !== undefined) {
      (this as { cause?: unknown }).cause = options.cause;
    }
    Error.captureStackTrace?.(this, new.target);
  }

  toJSON() {
    return {
      error: {
        code: this.code,
        message: this.expose ? this.message : 'An unexpected error occurred',
        ...(this.expose && this.details !== undefined ? { details: this.details } : {}),
      },
    };
  }
}

export class ValidationError extends AppError {
  constructor(message = 'Request validation failed', details?: unknown) {
    super(message, { code: 'VALIDATION_ERROR', statusCode: 422, details });
  }
}

export class BadRequestError extends AppError {
  constructor(message = 'Bad request', details?: unknown) {
    super(message, { code: 'BAD_REQUEST', statusCode: 400, details });
  }
}

export class UnauthenticatedError extends AppError {
  constructor(message = 'Authentication required', code: ErrorCode = 'UNAUTHENTICATED') {
    super(message, { code, statusCode: 401 });
  }
}

export class ForbiddenError extends AppError {
  constructor(message = 'You do not have permission to perform this action') {
    super(message, { code: 'FORBIDDEN', statusCode: 403 });
  }
}

export class NotFoundError extends AppError {
  constructor(resource = 'Resource') {
    super(`${resource} not found`, { code: 'NOT_FOUND', statusCode: 404 });
  }
}

export class ConflictError extends AppError {
  constructor(message = 'Resource conflict', details?: unknown) {
    super(message, { code: 'CONFLICT', statusCode: 409, details });
  }
}

export class RateLimitError extends AppError {
  constructor(message = 'Too many requests') {
    super(message, { code: 'RATE_LIMITED', statusCode: 429, retryable: true });
  }
}

/** Raised when an upstream third-party API fails in a way we cannot recover from. */
export class ExternalServiceError extends AppError {
  constructor(
    message: string,
    options: { service: string; statusCode?: number; retryable?: boolean; details?: unknown } = {
      service: 'unknown',
    },
  ) {
    super(message, {
      code: 'EXTERNAL_SERVICE_ERROR',
      statusCode: 502,
      details: { service: options.service, ...(options.details ? { details: options.details } : {}) },
      retryable: options.retryable ?? false,
    });
  }
}

export class ExternalServiceTimeoutError extends ExternalServiceError {
  constructor(service: string, timeoutMs: number) {
    super(`Upstream service "${service}" timed out after ${timeoutMs}ms`, {
      service,
      retryable: true,
    });
    Object.defineProperty(this, 'code', { value: 'EXTERNAL_SERVICE_TIMEOUT', enumerable: true });
  }
}

/** Raised when the circuit breaker for an upstream service is open. */
export class CircuitOpenError extends AppError {
  constructor(service: string, retryAfterMs?: number) {
    super(`Circuit breaker is open for "${service}"`, {
      code: 'CIRCUIT_OPEN',
      statusCode: 503,
      details: { service, retryAfterMs },
      retryable: true,
    });
  }
}

/** Raised when the AI provider returns a response we cannot use. */
export class AiProviderError extends AppError {
  constructor(message: string, details?: unknown) {
    super(message, { code: 'AI_PROVIDER_ERROR', statusCode: 502, details, retryable: true });
  }
}

/** Raised when AI output fails schema / guardrail validation. */
export class AiOutputInvalidError extends AppError {
  constructor(message: string, details?: unknown) {
    super(message, { code: 'AI_OUTPUT_INVALID', statusCode: 422, details });
  }
}

export class TransactionError extends AppError {
  constructor(message = 'Transaction could not be committed', details?: unknown) {
    super(message, { code: 'TRANSACTION_FAILED', statusCode: 500, details });
  }
}

/** Type guard used by the error middleware to separate expected from unexpected faults. */
export function isAppError(error: unknown): error is AppError {
  return error instanceof AppError;
}
