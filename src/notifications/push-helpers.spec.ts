import { BadRequestException } from '@nestjs/common';
import { validatePushEndpoint } from './endpoint-policy';
import { isQuietHours, isValidTimeZone, localHour } from './quiet-hours';
import { deviceLabelFromUserAgent } from './notifications.service';
import { copy } from './notification-copy';

describe('validatePushEndpoint (SSRF guard)', () => {
  it.each([
    'https://fcm.googleapis.com/fcm/send/abc123',
    'https://updates.push.services.mozilla.com/wpush/v2/xyz',
    'https://web.push.apple.com/QGx',
    'https://wns2-par02p.notify.windows.com/w/?token=abc',
  ])('accepts a real push service: %s', (url) => {
    expect(validatePushEndpoint(url).endpoint).toContain('https://');
  });

  it.each([
    ['http (not https)', 'http://fcm.googleapis.com/fcm/send/abc'],
    ['unknown host', 'https://evil.example.com/push'],
    ['look-alike host', 'https://fcm.googleapis.com.evil.com/x'],
    ['look-alike suffix', 'https://notfcm.googleapis.com.attacker.io/x'],
    ['loopback IP', 'https://127.0.0.1/x'],
    ['private IP', 'https://10.0.0.5/x'],
    ['IPv6 literal', 'https://[::1]/x'],
    ['localhost', 'https://localhost/x'],
    ['custom port', 'https://fcm.googleapis.com:8443/x'],
    ['credentials in URL', 'https://user:pass@fcm.googleapis.com/x'],
    ['not a URL', 'not a url'],
    ['empty', ''],
    ['too long', 'https://fcm.googleapis.com/' + 'a'.repeat(3000)],
    ['javascript scheme', 'javascript:alert(1)'],
    ['file scheme', 'file:///etc/passwd'],
  ])('rejects %s', (_name, url) => {
    expect(() => validatePushEndpoint(url)).toThrow(BadRequestException);
  });

  it('honours operator-configured extra suffixes', () => {
    expect(() => validatePushEndpoint('https://push.example.net/x')).toThrow();
    expect(
      validatePushEndpoint('https://a.push.example.net/x', [
        '.push.example.net',
      ]).host,
    ).toBe('a.push.example.net');
  });
});

describe('quiet hours', () => {
  const prefs = (over = {}) => ({
    quietHoursEnabled: true,
    quietHoursStart: 22,
    quietHoursEnd: 8,
    timezone: 'UTC',
    ...over,
  });
  const at = (iso: string) => new Date(iso);

  it('wraps midnight (22 -> 8)', () => {
    expect(isQuietHours(prefs(), at('2026-06-01T23:00:00Z'))).toBe(true);
    expect(isQuietHours(prefs(), at('2026-06-01T03:00:00Z'))).toBe(true);
    expect(isQuietHours(prefs(), at('2026-06-01T08:00:00Z'))).toBe(false); // end exclusive
    expect(isQuietHours(prefs(), at('2026-06-01T12:00:00Z'))).toBe(false);
    expect(isQuietHours(prefs(), at('2026-06-01T22:00:00Z'))).toBe(true); // start inclusive
  });

  it('handles a same-day window (13 -> 15)', () => {
    const p = prefs({ quietHoursStart: 13, quietHoursEnd: 15 });
    expect(isQuietHours(p, at('2026-06-01T14:00:00Z'))).toBe(true);
    expect(isQuietHours(p, at('2026-06-01T15:00:00Z'))).toBe(false);
  });

  it('evaluates in the USER timezone, not UTC', () => {
    // 23:00 UTC is 08:00 next day in Tokyo (UTC+9): not quiet there.
    expect(
      isQuietHours(
        prefs({ timezone: 'Asia/Tokyo' }),
        at('2026-06-01T23:00:00Z'),
      ),
    ).toBe(false);
    // 14:00 UTC is 23:00 in Tokyo: quiet there.
    expect(
      isQuietHours(
        prefs({ timezone: 'Asia/Tokyo' }),
        at('2026-06-01T14:00:00Z'),
      ),
    ).toBe(true);
    // New York is UTC-4 in June: 03:00 UTC = 23:00 previous day: quiet.
    expect(
      isQuietHours(
        prefs({ timezone: 'America/New_York' }),
        at('2026-06-01T03:00:00Z'),
      ),
    ).toBe(true);
  });

  it('is off when disabled or when start == end', () => {
    expect(
      isQuietHours(
        prefs({ quietHoursEnabled: false }),
        at('2026-06-01T23:00:00Z'),
      ),
    ).toBe(false);
    expect(
      isQuietHours(
        prefs({ quietHoursStart: 5, quietHoursEnd: 5 }),
        at('2026-06-01T05:00:00Z'),
      ),
    ).toBe(false);
  });

  it('tolerates an invalid stored timezone by falling back to UTC', () => {
    expect(localHour(at('2026-06-01T10:00:00Z'), 'Not/AZone')).toBe(10);
    expect(isValidTimeZone('Not/AZone')).toBe(false);
    expect(isValidTimeZone('Africa/Accra')).toBe(true);
  });
});

describe('device label', () => {
  it('derives a short label and never keeps the raw user agent', () => {
    expect(
      deviceLabelFromUserAgent(
        'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/120.0 Mobile Safari/537.36',
      ),
    ).toBe('Chrome on Android');
    expect(
      deviceLabelFromUserAgent(
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0) Safari/604.1',
      ),
    ).toBe('Safari on iOS');
    expect(deviceLabelFromUserAgent(undefined)).toBeNull();
  });
});

describe('notification copy (betting-adjacent compliance)', () => {
  const all = [
    copy.kickoffReminder('tip-1', 'pred-1'),
    copy.predictionSettled({
      tipId: 't',
      predictionId: 'p',
      status: 'correct',
      points: 12,
      winStreak: 3,
    }),
    copy.predictionSettled({
      tipId: 't',
      predictionId: 'p',
      status: 'incorrect',
      points: 0,
      winStreak: 0,
    }),
    copy.predictionSettled({
      tipId: 't',
      predictionId: 'p',
      status: 'void',
      points: 0,
      winStreak: 0,
    }),
    copy.streakAtRisk(4, '2026-01-01'),
    copy.vipExpiring(2, 's-1'),
    copy.vipExpired('s-1'),
    copy.newVipTips(3),
    copy.newVipTips(null),
    copy.test(),
  ];

  it('never uses pressure, guarantee or loss-framing language', () => {
    const banned =
      /guarantee|sure ?win|can'?t lose|last chance|hurry|don'?t miss|act now|limited time|only .* left|you('| wi)ll win|easy money|risk[- ]free|lose your|losing your|big win/i;
    for (const { payload } of all) {
      expect(`${payload.title} ${payload.body}`).not.toMatch(banned);
    }
  });

  it('contains no email, odds, pick or match data and uses a path-only url', () => {
    for (const { payload } of all) {
      expect(JSON.stringify(payload)).not.toMatch(/@|odds|\bvs?\b\.? /i);
      expect(payload.url).toMatch(/^\/(?!\/)/);
      expect(payload.v).toBe(1);
      expect(payload.tag.length).toBeGreaterThan(0);
      expect(Buffer.byteLength(JSON.stringify(payload))).toBeLessThan(1000);
    }
  });

  it('sets sensible TTLs (reminders expire quickly; nothing lives longer than a day)', () => {
    expect(copy.kickoffReminder('t', 'p').options.ttl).toBeLessThanOrEqual(
      3600,
    );
    for (const b of all) expect(b.options.ttl).toBeLessThanOrEqual(24 * 3600);
  });
});
