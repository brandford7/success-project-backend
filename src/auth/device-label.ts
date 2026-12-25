/**
 * Friendly, server-derived label for a session's user agent, e.g.
 * "Chrome on Android" or "Safari on iPhone". Deliberately coarse (no versions):
 * enough to recognise a device, nothing more. Unknown or empty agents become
 * "Other app or browser".
 */
export function deviceLabelFor(userAgent: string | null | undefined): string {
  const ua = (userAgent ?? '').trim();
  if (!ua) return 'Other app or browser';

  const os = /iPhone/i.test(ua)
    ? 'iPhone'
    : /iPad/i.test(ua)
      ? 'iPad'
      : /Android/i.test(ua)
        ? 'Android'
        : /Windows/i.test(ua)
          ? 'Windows'
          : /Mac OS X|Macintosh/i.test(ua)
            ? 'Mac'
            : /CrOS/i.test(ua)
              ? 'ChromeOS'
              : /Linux/i.test(ua)
                ? 'Linux'
                : null;

  // Order matters: Edge/Opera/Samsung UAs also contain "Chrome" and "Safari".
  const browser = /Edg\//i.test(ua)
    ? 'Edge'
    : /OPR\/|Opera/i.test(ua)
      ? 'Opera'
      : /SamsungBrowser/i.test(ua)
        ? 'Samsung Internet'
        : /Firefox\/|FxiOS/i.test(ua)
          ? 'Firefox'
          : /Chrome\/|CriOS/i.test(ua)
            ? 'Chrome'
            : /Safari\//i.test(ua)
              ? 'Safari'
              : null;

  if (browser && os) return `${browser} on ${os}`;
  if (browser) return browser;
  if (os) return `App on ${os}`;
  return 'Other app or browser';
}
