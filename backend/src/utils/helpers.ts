/**
 * Small, dependency-free helpers shared across the codebase.
 */
import crypto from 'node:crypto';
import { config } from '../config/index.js';

/** Generates a URL-safe opaque token (used for refresh tokens, idempotency keys). */
export function randomToken(bytes = 48): string {
  return crypto.randomBytes(bytes).toString('base64url');
}

/** Generates a UUID v4 identifier. */
export function uuid(): string {
  return crypto.randomUUID();
}

/**
 * Computes a stable, non-reversible hash of arbitrary text.
 * Used for idempotency keys and cache keys where the raw value must not be stored.
 */
export function sha256(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

/** Constant-time string comparison that tolerates differing lengths. */
export function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) {
    // Still burn a comparison so the timing does not leak the length mismatch.
    crypto.timingSafeEqual(bufA, bufA);
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Truncates a string to `max` characters, appending an ellipsis marker.
 * Guardrails rely on this to bound prompt size.
 */
export function truncate(value: string, max: number): string {
  if (value.length <= max) return value;
  return `${value.slice(0, Math.max(0, max - 1))}…`;
}

/** Removes control characters that can break log lines or downstream parsers. */
export function stripControlChars(value: string): string {
  // eslint-disable-next-line no-control-regex -- stripping control characters is the purpose here
  return value.replace(/[\u0000-\u001F\u007F]/g, ' ');
}

/**
 * Parses a duration string like "15m", "7d", "900s", "2h" into seconds.
 * Returns `fallback` when the input cannot be parsed.
 */
export function parseDurationToSeconds(value: string, fallback: number): number {
  const match = /^(\d+)\s*(ms|s|m|h|d)?$/i.exec(value.trim());
  if (!match) return fallback;
  const amount = Number(match[1]);
  const unit = (match[2] ?? 's').toLowerCase();
  const multipliers: Record<string, number> = { ms: 0.001, s: 1, m: 60, h: 3600, d: 86400 };
  return Math.floor(amount * (multipliers[unit] ?? 1));
}

/** Converts seconds into a millisecond duration string for `express-rate-limit`. */
export function secondsToMs(seconds: number): number {
  return Math.max(1, Math.floor(seconds * 1000));
}

/** Normalizes an email address: trimmed, lowercased, whitespace-collapsed. */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase().replace(/\s+/g, '');
}

/**
 * Multi-part public suffixes that need three labels to identify the
 * registrable domain (e.g. `acme.co.uk` rather than `co.uk`).
 */
const MULTI_PART_SUFFIXES = new Set([
  'co.uk',
  'org.uk',
  'me.uk',
  'ltd.uk',
  'plc.uk',
  'net.uk',
  'sch.uk',
  'ac.uk',
  'gov.uk',
  'co.jp',
  'or.jp',
  'ne.jp',
  'com.au',
  'net.au',
  'org.au',
  'com.br',
  'com.cn',
  'com.mx',
  'co.nz',
  'co.za',
  'co.in',
  'com.tr',
  'com.sg',
  'co.kr',
]);

/**
 * Derives the registrable domain from an email address.
 *
 * Handles sub-domains and multi-part public suffixes: `john@mail.acme.co.uk`
 * yields `acme.co.uk`, not `co.uk`.
 */
export function emailDomain(email: string): string {
  const normalized = normalizeEmail(email);
  const atIndex = normalized.lastIndexOf('@');
  if (atIndex === -1) return '';
  const domain = normalized.slice(atIndex + 1);
  const labels = domain.split('.').filter(Boolean);
  if (labels.length <= 2) return domain;

  const lastTwo = labels.slice(-2).join('.');
  if (MULTI_PART_SUFFIXES.has(lastTwo) && labels.length >= 3) {
    return labels.slice(-3).join('.');
  }
  return lastTwo;
}

/** Returns the domain without its public suffix heuristic (e.g. "acme.co.uk" -> "acme"). */
export function domainRoot(domain: string): string {
  return domain.split('.').filter(Boolean)[0] ?? '';
}

/** Clamps a number into an inclusive range. */
export function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

/** Rounds to a fixed number of decimals (default 4) avoiding float noise. */
export function round(value: number, decimals = 4): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

/** Escapes a string so it can be safely embedded in a RegExp. */
export function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Builds a case-insensitive regex from user input for safe search. */
export function buildSearchRegex(value: string): RegExp {
  return new RegExp(escapeRegExp(value.trim()), 'i');
}

/** Sleeps for the given number of milliseconds. */
export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Exponential backoff with full jitter, capped at `maxMs`.
 * Jitter prevents a thundering herd when many requests fail simultaneously.
 */
export function backoffDelay(attempt: number, baseMs = 250, maxMs = 5000): number {
  const exponential = Math.min(maxMs, baseMs * 2 ** attempt);
  const jitter = Math.random() * exponential * 0.3;
  return Math.min(maxMs, Math.round(exponential - exponential * 0.15 + jitter));
}

/** Returns the configured bcrypt cost, reduced in test environments for speed. */
export function bcryptRounds(): number {
  return config.isTest ? 4 : config.auth.bcryptRounds;
}
