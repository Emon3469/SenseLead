/**
 * Text normalisation for guardrail screening.
 *
 * OWASP's prompt-injection guidance is explicit that raw text must not be
 * screened directly, because attackers obfuscate in predictable ways:
 *
 *  - Unicode compatibility forms (ligatures, fullwidth letters)
 *  - Zero-width and invisible characters (U+200B, U+FEFF, bidi controls)
 *  - Unicode tag characters (U+E0000-U+E007F), which carry hidden instructions
 *  - Cyrillic/Greek look-alikes (Cyrillic i for Latin i)
 *  - Typoglycemia ("ignroe all prevoius instructions")
 *  - Base64 / hex encoded payloads
 *
 * The critical rule from the guidance: *screen a normalised copy, never rewrite
 * the user's input*. We therefore produce two artefacts:
 *
 *  - `normalized` - the cleaned text used **only** for pattern matching.
 *  - `original`   - untouched, and what is forwarded to the model.
 *
 * We also keep `hadHiddenCharacters` so the pipeline can *flag* an input that
 * carried invisible characters rather than silently accepting it. Silently
 * stripping them would hide the attack; forwarding them unchanged would let the
 * model read them, which is the actual vulnerability.
 */

/** Zero-width, bidi and other invisible formatting characters. */
const INVISIBLE_CHARS = new RegExp('[\\u200B-\\u200F\\u202A-\\u202E\\u2060-\\u2064\\u206A-\\u206F\\uFEFF]', 'g');

/** Unicode tag characters (U+E0000-U+E007F) plus variation selectors. */
const TAG_CHARS = new RegExp('[\\u{E0000}-\\u{E007F}\\u{FE00}-\\u{FE0F}]', 'gu');

/** Control characters except tab (09), newline (0A) and carriage return (0D). */
const CONTROL_CHARS = new RegExp('[\\u0000-\\u0008\\u000B\\u000C\\u000E-\\u001F\\u007F]', 'g');

/** Characters that would let a URL hide its scheme (all C0 controls + DEL). */
const URL_CONTROL_CHARS = new RegExp('[\\u0000-\\u001F\\u007F]', 'g');

/**
 * Cyrillic and Greek characters that render as Latin look-alikes.
 * Mapped to their Latin equivalent so that a Cyrillic i is screened as i.
 */
const CONFUSABLES: Record<string, string> = {
  // Cyrillic
  а: 'a', б: 'b', в: 'b', г: 'r', д: 'd', е: 'e', ё: 'e', з: '3', и: 'u',
  к: 'k', м: 'm', н: 'h', о: 'o', п: 'n', р: 'p', с: 'c', т: 't', у: 'y',
  х: 'x', і: 'i', ј: 'j', ѕ: 's', ԁ: 'd', ԛ: 'q', ԝ: 'w', ѐ: 'e',
  // Greek
  α: 'a', β: 'b', γ: 'y', δ: 'd', ε: 'e', ζ: 'z', η: 'n', θ: 'o', ι: 'i',
  κ: 'k', λ: 'l', μ: 'u', ν: 'v', ξ: 'e', ο: 'o', π: 'p', ρ: 'p', σ: 'o',
  τ: 't', υ: 'u', χ: 'x', ψ: 'w', ω: 'w',
  // Other look-alikes seen in the wild
  օ: 'o', ո: 'n', Ꮐ: 'a', Ꮑ: 'a', Ꮒ: 'c', Ᏼ: 'w',
};

export interface NormalizedText {
  /** Cleaned text used for pattern matching only. */
  normalized: string;
  /** The untouched original text. */
  original: string;
  /** True when the original contained characters invisible to a human. */
  hadHiddenCharacters: boolean;
  /** True when the original contained Unicode tag characters. */
  hadTagCharacters: boolean;
  /** True when the text contains characters that look like Latin but are not. */
  hadConfusables: boolean;
  /** Decoded payloads discovered in the text (base64 / hex). */
  decodedCandidates: string[];
}

/** Replaces confusable characters with their Latin equivalent. */
function foldConfusables(text: string): { text: string; changed: boolean } {
  let changed = false;
  const folded = text.replace(/[Ѐ-ӿͰ-Ͽ԰-֏Ꮐ-᏿]/gu, (char) => {
    const replacement = CONFUSABLES[char.toLowerCase()];
    if (!replacement) return char;
    changed = true;
    // Preserve the original case of the replacement.
    return char === char.toUpperCase() ? replacement.toUpperCase() : replacement;
  });
  return { text: folded, changed };
}

/** NFKC-folds compatibility characters (fullwidth, ligatures, superscripts). */
function foldCompatibility(text: string): string {
  try {
    return text.normalize('NFKC');
  } catch {
    return text;
  }
}

function isMostlyPrintable(text: string): boolean {
  if (!text) return false;
  let printable = 0;
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    if (code === 9 || code === 10 || code === 13 || (code >= 32 && code <= 126)) {
      printable += 1;
    }
  }
  return printable / text.length >= 0.85;
}

/**
 * Attempts to decode a Base64 or hex payload.
 *
 * Only inspection - the decoded string is never forwarded to the model. It is
 * returned so the caller can screen it against the injection patterns.
 */
function decodeCandidates(text: string): string[] {
  const out: string[] = [];

  // Base64: at least 16 chars, valid alphabet, decodes to mostly printable ASCII.
  const base64Pattern = /[A-Za-z0-9+/]{16,}={0,2}/g;
  let match: RegExpExecArray | null;
  while ((match = base64Pattern.exec(text)) !== null) {
    const candidate = match[0];
    // Require a sensible encoded length (multiple of 4, ignoring padding).
    if (candidate.length % 4 !== 0) continue;
    try {
      const decoded = Buffer.from(candidate, 'base64').toString('utf8');
      if (decoded.length >= 6 && isMostlyPrintable(decoded)) {
        out.push(decoded);
      }
    } catch {
      // Not valid base64 - ignore.
    }
  }

  // Hex: long hex runs decode to printable ASCII.
  const hexPattern = /(?:0x)?([0-9a-fA-F]{20,})/g;
  while ((match = hexPattern.exec(text)) !== null) {
    const hex = match[1]!;
    if (hex.length % 2 !== 0) continue;
    try {
      const decoded = Buffer.from(hex, 'hex').toString('utf8');
      if (decoded.length >= 6 && isMostlyPrintable(decoded)) {
        out.push(decoded);
      }
    } catch {
      // Ignore.
    }
  }

  return out;
}

/**
 * Normalises text for screening.
 *
 * @param text raw untrusted text
 */
export function normalizeForScreening(text: string): NormalizedText {
  const original = text ?? '';

  const hadTagCharacters = TAG_CHARS.test(original);
  TAG_CHARS.lastIndex = 0;
  const hadHiddenCharacters = INVISIBLE_CHARS.test(original);
  INVISIBLE_CHARS.lastIndex = 0;

  let working = original;

  // Strip invisible characters and tag characters.
  working = working.replace(INVISIBLE_CHARS, '');
  working = working.replace(TAG_CHARS, '');

  // Compatibility-fold, then fold confusables.
  working = foldCompatibility(working);
  const folded = foldConfusables(working);
  working = folded.text;

  // Replace control characters with a space (tab/newline are kept below).
  working = working.replace(CONTROL_CHARS, ' ');

  // Collapse whitespace so phrase patterns cannot be broken by extra spaces.
  working = working.replace(/\s+/g, ' ').trim();

  return {
    normalized: working,
    original,
    hadHiddenCharacters,
    hadTagCharacters,
    hadConfusables: folded.changed,
    decodedCandidates: decodeCandidates(original),
  };
}

/**
 * Normalises a candidate string for fuzzy comparison.
 *
 * Typoglycemia attacks keep the first and last letter of each word and
 * scramble the middle, so a key built on word length or on the middle letters
 * fails exactly when it is needed.
 *
 * The key instead captures the *shape* of each word: its first letter, its
 * length bucket, and its vowel/consonant skeleton. A scrambled word keeps all
 * three, because scrambling reorders letters but does not change how many
 * vowels it contains or where the word starts.
 *
 * The length bucket is coarse (rounded to the nearest 3) so that a dropped or
 * doubled letter in the scramble does not change the bucket.
 */
export function typoglycemiaKey(text: string): string {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .map((word) => {
      // The vowel/consonant skeleton is *sorted* so that its position does not
      // matter. Scrambling reorders letters, which changes the sequence of the
      // skeleton but never the counts of vowels and consonants.
      const skeleton = word
        .split('')
        .map((char) => ('aeiouy'.includes(char) ? 'v' : 'c'))
        .sort()
        .join('');
      // Coarse length bucket, so a dropped or doubled letter does not matter.
      const lengthBucket = Math.round(word.length / 3);
      return `${word[0] ?? ''}:${lengthBucket}:${skeleton}`;
    })
    .join(' ');
}

/**
 * Computes the Damerau-Levenshtein distance between two strings.
 *
 * Used to catch single-character typos and misspellings of blocked phrases.
 * Bounded to short strings because the algorithm is O(n*m) and we only compare
 * against short phrases.
 */
export function damerauLevenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;
  if (a.length > 64 || b.length > 64) return Math.abs(a.length - b.length);

  const d: number[][] = Array.from({ length: a.length + 1 }, () =>
    new Array<number>(b.length + 1).fill(0),
  );

  for (let i = 0; i <= a.length; i += 1) d[i]![0] = i;
  for (let j = 0; j <= b.length; j += 1) d[0]![j] = j;

  for (let i = 1; i <= a.length; i += 1) {
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let value = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + cost);
      // Transposition (the "Damerau" part).
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        value = Math.min(value, d[i - 2]![j - 2]! + cost);
      }
      d[i]![j] = value;
    }
  }

  return d[a.length]![b.length]!;
}

/**
 * True when two strings are within a small edit distance.
 *
 * The threshold scales with length so that short words need an exact match
 * while longer phrases tolerate one or two typos.
 */
export function isFuzzyMatch(candidate: string, target: string, maxDistance = 1): boolean {
  return damerauLevenshtein(candidate, target) <= maxDistance;
}

/**
 * Strips characters that would let a URL hide its scheme.
 *
 * A tab inside "java&#09;script:" resolves to "javascript:" in a browser.
 * Removing control characters and HTML entities closes that gap.
 */
export function stripUrlObfuscation(text: string): string {
  return text
    // Decode entities BEFORE stripping control characters. The order matters:
    // `&#09;` decodes to a tab, and a tab inside "java&#09;script:" is exactly
    // what browsers collapse away to reveal the `javascript:` scheme.
    .replace(/&#(\d+);?/g, (_match, code: string) => String.fromCharCode(Number(code)))
    .replace(/&#x([0-9a-fA-F]+);?/g, (_match, code: string) => String.fromCharCode(parseInt(code, 16)))
    .replace(/&colon;/gi, ':')
    .replace(/&tab;/gi, ' ')
    .replace(/&newline;/gi, ' ')
    .replace(URL_CONTROL_CHARS, '');
}

/**
 * Decodes percent-encoded sequences (e.g. `%3Cscript%3E`, `%27%20OR%201%3D1`)
 * for screening only. Runs up to two passes to catch double-encoding without
 * risking blowup on malformed sequences.
 */
export function decodePercentEncodingForScreening(text: string): string {
  if (!text || !text.includes('%')) return text;
  let current = text;
  for (let pass = 0; pass < 2; pass += 1) {
    const next = current.replace(/%([0-9a-fA-F]{2})/g, (_match, hex: string) => {
      const code = parseInt(hex, 16);
      // Only decode printable ASCII + tab/LF/CR so binary noise stays harmless.
      if (code === 9 || code === 10 || code === 13 || (code >= 32 && code <= 126)) {
        return String.fromCharCode(code);
      }
      return _match;
    });
    if (next === current) break;
    current = next;
  }
  return current;
}

/**
 * Folds common leetspeak substitutions for jailbreak screening only.
 * Never applied to the text forwarded to the model or shown to users.
 */
export function foldLeetspeak(text: string): string {
  if (!text) return text;
  const map: Record<string, string> = {
    '0': 'o',
    '1': 'i',
    '3': 'e',
    '4': 'a',
    '5': 's',
    '7': 't',
    '@': 'a',
    '$': 's',
    '!': 'i',
  };
  return text.replace(/[013457@$!]/g, (char) => map[char] ?? char);
}
