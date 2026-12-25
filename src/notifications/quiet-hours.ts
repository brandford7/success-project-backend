export interface QuietHoursPrefs {
  quietHoursEnabled: boolean;
  quietHoursStart: number;
  quietHoursEnd: number;
  timezone: string;
}

/** True if `tz` is a zone name the runtime's ICU knows (e.g. "Africa/Accra"). */
export function isValidTimeZone(tz: string): boolean {
  if (typeof tz !== 'string' || tz.length === 0 || tz.length > 64) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** Local hour of day (0-23) in `tz`; falls back to UTC for an unknown zone. */
export function localHour(date: Date, tz: string): number {
  const zone = isValidTimeZone(tz) ? tz : 'UTC';
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    hour: 'numeric',
    hourCycle: 'h23',
  }).formatToParts(date);
  const h = parts.find((p) => p.type === 'hour')?.value ?? '0';
  return Number(h) % 24;
}

/**
 * Quiet-hours check in the user's own timezone. The window may wrap midnight
 * (22 -> 8). Start == end means "no quiet window".
 */
export function isQuietHours(
  prefs: QuietHoursPrefs,
  now: Date = new Date(),
): boolean {
  if (!prefs.quietHoursEnabled) return false;
  const { quietHoursStart: start, quietHoursEnd: end } = prefs;
  if (start === end) return false;
  const h = localHour(now, prefs.timezone);
  return start < end ? h >= start && h < end : h >= start || h < end;
}
