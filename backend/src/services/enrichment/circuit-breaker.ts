/**
 * Circuit breaker.
 *
 * Prevents a failing upstream service from burning every request's timeout.'
 * The breaker moves OPEN after `failureThreshold` consecutive failures, then
 * allows a single probe request through after `resetTimeoutMs` (HALF_OPEN).
 * Success closes the breaker; failure re-opens it.
 */
import { CircuitOpenError } from '../../utils/errors.js';

export type CircuitState = 'CLOSED' | 'OPEN' | 'HALF_OPEN';

export interface CircuitBreakerOptions {
  name: string;
  failureThreshold: number;
  resetTimeoutMs: number;
  /** Optional hook invoked whenever the state changes. */
  onStateChange?: (from: CircuitState, to: CircuitState) => void;
  now?: () => number;
}

export interface CircuitBreakerSnapshot {
  name: string;
  state: CircuitState;
  failures: number;
  successCount: number;
  rejectionCount: number;
  lastFailureAt: number | null;
  openedAt: number | null;
  nextAttemptAt: number | null;
}

export class CircuitBreaker {
  private state: CircuitState = 'CLOSED';
  private failures = 0;
  private successCount = 0;
  private rejectionCount = 0;
  private lastFailureAt: number | null = null;
  private openedAt: number | null = null;
  private nextAttemptAt: number | null = null;
  private readonly now: () => number;

  constructor(private readonly options: CircuitBreakerOptions) {
    this.now = options.now ?? Date.now;
  }

  get currentState(): CircuitState {
    // Lazily transition OPEN -> HALF_OPEN once the cool-down has elapsed.
    if (this.state === 'OPEN' && this.nextAttemptAt !== null && this.now() >= this.nextAttemptAt) {
      this.transition('HALF_OPEN');
    }
    return this.state;
  }

  get isOpen(): boolean {
    return this.currentState === 'OPEN';
  }

  /** Throws `CircuitOpenError` when the breaker rejects the call. */
  assertAllowed(): void {
    if (this.currentState === 'OPEN') {
      this.rejectionCount += 1;
      const retryAfterMs = this.nextAttemptAt !== null ? Math.max(0, this.nextAttemptAt - this.now()) : undefined;
      throw new CircuitOpenError(this.options.name, retryAfterMs);
    }
  }

  onSuccess(): void {
    this.successCount += 1;
    this.failures = 0;
    this.lastFailureAt = null;
    if (this.state !== 'CLOSED') this.transition('CLOSED');
  }

  onFailure(): void {
    this.failures += 1;
    this.lastFailureAt = this.now();
    if (this.state === 'HALF_OPEN') {
      this.trip();
      return;
    }
    if (this.state === 'CLOSED' && this.failures >= this.options.failureThreshold) {
      this.trip();
    }
  }

  private trip(): void {
    this.openedAt = this.now();
    this.nextAttemptAt = this.now() + this.options.resetTimeoutMs;
    this.transition('OPEN');
  }

  private transition(to: CircuitState): void {
    if (this.state === to) return;
    const from = this.state;
    this.state = to;
    this.options.onStateChange?.(from, to);
  }

  snapshot(): CircuitBreakerSnapshot {
    return {
      name: this.options.name,
      state: this.currentState,
      failures: this.failures,
      successCount: this.successCount,
      rejectionCount: this.rejectionCount,
      lastFailureAt: this.lastFailureAt,
      openedAt: this.openedAt,
      nextAttemptAt: this.nextAttemptAt,
    };
  }

  /** Resets the breaker to its initial state (used by tests and admin reset). */
  reset(): void {
    this.state = 'CLOSED';
    this.failures = 0;
    this.successCount = 0;
    this.rejectionCount = 0;
    this.lastFailureAt = null;
    this.openedAt = null;
    this.nextAttemptAt = null;
  }
}
