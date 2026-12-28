import type { TransformFnParams } from 'class-transformer';

/**
 * International phone numbers in E.164: "+" then 8 to 15 digits, the first
 * digit of the country code never 0 ("+233241234567", "+919876543210",
 * "+254712345678"). Visitors come from many countries, so no country list is
 * enforced; the country code is required because a local number ("024 123
 * 4567") is ambiguous across countries.
 */
export const E164 = /^\+[1-9]\d{7,14}$/;

export const PHONE_FORMAT_MESSAGE =
  'Enter your phone number with its country code, e.g. +233 24 123 4567 or +91 98765 43210';

/**
 * Canonical E.164 form of a typed number, or null when it is not one.
 * Strips spaces, dashes, dots and brackets, and turns a leading "00"
 * (international dialling prefix) into "+". "+44 (0)20 ..." drops the
 * trunk "(0)". Numbers without "+" or "00" are rejected (no guessing).
 */
export function normalizePhone(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  let s = raw.trim().replace(/\(0\)/g, '');
  s = s.replace(/[\s\-.()\u00a0]/g, '');
  if (s.startsWith('00')) s = '+' + s.slice(2);
  return E164.test(s) ? s : null;
}

/**
 * DTO transform: the canonical number when the input is a valid E.164 number,
 * otherwise the trimmed input untouched so the validator rejects it with a
 * clear message (non-strings pass through to the type validators).
 */
export const toE164 = ({ value }: TransformFnParams): unknown => {
  if (typeof value !== 'string') return value as unknown;
  return normalizePhone(value) ?? value.trim();
};

/**
 * E.164 form of a number in the formats the old sign-up form accepted, which
 * only allowed Ghana and Nigeria: (+)233 or 0 then [2-5] + 8 digits (Ghana,
 * 10 digits locally), (+)234 or 0 then [7-9] + 9 digits (Nigeria, 11 digits
 * locally). The two local forms differ in length, so they cannot be confused.
 * Already-international numbers are returned in canonical form; anything else
 * is null. Used by the PhoneE164 data migration and as a login fallback so
 * people who still type "024..." find their converted account.
 */
export function legacyPhoneToE164(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const e164 = normalizePhone(raw);
  if (e164) return e164;
  const s = raw.trim().replace(/[\s\-.()\u00a0]/g, '');
  let m = /^(?:233|0)([2-5]\d{8})$/.exec(s);
  if (m) return `+233${m[1]}`;
  m = /^(?:234|0)([7-9]\d{9})$/.exec(s);
  if (m) return `+234${m[1]}`;
  return null;
}

/**
 * Values to match a typed number against in the users table: the canonical
 * E.164 form first, then the old Ghana/Nigeria local form converted (rows
 * were converted by the PhoneE164 migration), then the trimmed input when it
 * differs (rows the migration could not convert keep their raw value). Empty
 * for blank input.
 */
export function phoneLookupCandidates(raw: unknown): string[] {
  if (typeof raw !== 'string' || !raw.trim()) return [];
  const out = [normalizePhone(raw), legacyPhoneToE164(raw), raw.trim()].filter(
    (v): v is string => !!v,
  );
  return [...new Set(out)];
}
