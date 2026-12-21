import { describe, expect, it } from 'vitest';
import {
  backoffDelay,
  bcryptRounds,
  buildSearchRegex,
  clamp,
  domainRoot,
  emailDomain,
  escapeRegExp,
  normalizeEmail,
  parseDurationToSeconds,
  round,
  safeEqual,
  sha256,
  stripControlChars,
  truncate,
} from '../../src/utils/helpers.js';

describe('normalizeEmail', () => {
  it('lowercases and trims', () => {
    expect(normalizeEmail('  John.Doe@Example.COM ')).toBe('john.doe@example.com');
  });

  it('collapses internal whitespace', () => {
    expect(normalizeEmail('john   doe@example.com')).toBe('johndoe@example.com');
  });

  it('handles an empty string', () => {
    expect(normalizeEmail('')).toBe('');
  });
});

describe('emailDomain', () => {
  it('extracts a simple domain', () => {
    expect(emailDomain('john@acme.com')).toBe('acme.com');
  });

  it('extracts the registrable domain from a sub-domain', () => {
    expect(emailDomain('john@mail.acme.co.uk')).toBe('acme.co.uk');
  });

  it('returns an empty string when there is no @', () => {
    expect(emailDomain('not-an-email')).toBe('');
  });

  it('handles an email with no domain', () => {
    expect(emailDomain('john@')).toBe('');
  });
});

describe('domainRoot', () => {
  it('returns the first label', () => {
    expect(domainRoot('acme.co.uk')).toBe('acme');
  });

  it('returns an empty string for an empty domain', () => {
    expect(domainRoot('')).toBe('');
  });
});

describe('safeEqual', () => {
  it('returns true for identical strings', () => {
    expect(safeEqual('abc123', 'abc123')).toBe(true);
  });

  it('returns false for different strings of equal length', () => {
    expect(safeEqual('abc123', 'abd123')).toBe(false);
  });

  it('returns false for strings of different lengths without throwing', () => {
    expect(safeEqual('short', 'much-longer-value')).toBe(false);
  });

  it('handles empty strings', () => {
    expect(safeEqual('', '')).toBe(true);
  });
});

describe('sha256', () => {
  it('is deterministic', () => {
    expect(sha256('lead')).toBe(sha256('lead'));
  });

  it('produces different digests for different inputs', () => {
    expect(sha256('a')).not.toBe(sha256('b'));
  });

  it('returns a 64-character hex digest', () => {
    expect(sha256('x')).toMatch(/^[a-f0-9]{64}$/);
  });
});

describe('truncate', () => {
  it('leaves short strings untouched', () => {
    expect(truncate('short', 10)).toBe('short');
  });

  it('truncates and appends an ellipsis', () => {
    const result = truncate('abcdefghij', 5);
    expect(result.length).toBe(5);
    expect(result.endsWith('…')).toBe(true);
  });

  it('handles a max of 0 without throwing', () => {
    expect(() => truncate('abc', 0)).not.toThrow();
  });
});

describe('stripControlChars', () => {
  it('replaces control characters with a space', () => {
    const control = String.fromCharCode(7);
    expect(stripControlChars(`a${control}b`)).toBe('a b');
  });

  it('leaves normal text untouched', () => {
    expect(stripControlChars('normal text')).toBe('normal text');
  });
});

describe('parseDurationToSeconds', () => {
  it.each([
    ['15m', 900],
    ['7d', 604800],
    ['900s', 900],
    ['2h', 7200],
    ['500ms', 0],
    ['60', 60],
  ])('parses %s to %i seconds', (input, expected) => {
    expect(parseDurationToSeconds(input, 1)).toBe(expected);
  });

  it('returns the fallback for unparseable input', () => {
    expect(parseDurationToSeconds('not-a-duration', 42)).toBe(42);
  });

  it('is case insensitive', () => {
    expect(parseDurationToSeconds('5M', 1)).toBe(300);
  });
});

describe('escapeRegExp / buildSearchRegex', () => {
  it('escapes regex metacharacters', () => {
    expect(escapeRegExp('a.b*c')).toBe('a\\.b\\*c');
  });

  it('matches literally rather than as a pattern', () => {
    const regex = buildSearchRegex('a.b');
    expect(regex.test('a.b')).toBe(true);
    expect(regex.test('axb')).toBe(false);
  });

  it('is case insensitive', () => {
    expect(buildSearchRegex('ACME').test('acme')).toBe(true);
  });
});

describe('clamp', () => {
  it('clamps above the maximum', () => {
    expect(clamp(5, 0, 1)).toBe(1);
  });

  it('clamps below the minimum', () => {
    expect(clamp(-5, 0, 1)).toBe(0);
  });

  it('leaves values in range untouched', () => {
    expect(clamp(0.5, 0, 1)).toBe(0.5);
  });
});

describe('round', () => {
  it('rounds to the requested precision', () => {
    expect(round(0.123456789, 4)).toBe(0.1235);
  });

  it('avoids floating point noise', () => {
    expect(round(0.1 + 0.2)).toBe(0.3);
  });
});

describe('backoffDelay', () => {
  it('grows with the attempt number', () => {
    const first = backoffDelay(0, 100, 5000);
    const second = backoffDelay(1, 100, 5000);
    expect(second).toBeGreaterThanOrEqual(first);
  });

  it('never exceeds the cap', () => {
    expect(backoffDelay(20, 100, 1000)).toBeLessThanOrEqual(1000);
  });

  it('always returns a positive delay', () => {
    for (let attempt = 0; attempt < 10; attempt += 1) {
      expect(backoffDelay(attempt)).toBeGreaterThan(0);
    }
  });
});

describe('bcryptRounds', () => {
  it('is reduced in the test environment', () => {
    expect(bcryptRounds()).toBe(4);
  });
});
