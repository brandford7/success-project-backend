/**
 * The only NOWPayments API bases the server may call. NOWPAYMENTS_BASE_URL is
 * validated against this list (https, exact host, /v1 path) so a typo or a
 * malicious value can never point the API key at an arbitrary host (SSRF /
 * credential leak).
 */
export const NOWPAYMENTS_LIVE_BASE_URL = 'https://api.nowpayments.io/v1';
export const NOWPAYMENTS_SANDBOX_BASE_URL =
  'https://api-sandbox.nowpayments.io/v1';
export const NOWPAYMENTS_ALLOWED_BASE_URLS: readonly string[] = [
  NOWPAYMENTS_LIVE_BASE_URL,
  NOWPAYMENTS_SANDBOX_BASE_URL,
];

/** Normalises (trailing slash) and checks a configured base URL; null if not allowed. */
export function normaliseNowPaymentsBaseUrl(value: string): string | null {
  const trimmed = value.trim().replace(/\/+$/, '');
  return NOWPAYMENTS_ALLOWED_BASE_URLS.includes(trimmed) ? trimmed : null;
}
