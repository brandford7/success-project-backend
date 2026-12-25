import type { TransformFnParams } from 'class-transformer';

/**
 * Typed `@Transform` helpers for DTOs.
 *
 * They only touch strings and pass everything else through untouched, so a
 * non-string payload (`{ "email": 123 }`, `null`, an array) reaches the
 * validators and is rejected with a 400 — rather than crashing the transform
 * with a TypeError (`value.trim is not a function`), which surfaced as a 500.
 */
export const trim = ({ value }: TransformFnParams): unknown =>
  typeof value === 'string' ? value.trim() : (value as unknown);

export const trimLower = ({ value }: TransformFnParams): unknown =>
  typeof value === 'string' ? value.trim().toLowerCase() : (value as unknown);

/**
 * "true"/"false" strings (query strings, form posts) to booleans. Deliberately
 * NOT `@Type(() => Boolean)`: `Boolean("false") === true`.
 */
export const toBoolean = ({ value }: TransformFnParams): unknown => {
  if (value === 'true' || value === true) return true;
  if (value === 'false' || value === false) return false;
  return value as unknown;
};
