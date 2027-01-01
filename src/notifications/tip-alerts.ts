/**
 * Pure rules for the automatic "new tips are up" pushes (no I/O, unit tested).
 * See NotificationTipAlertsService for the moving parts.
 */

export type TipAlertKind = 'free' | 'vip';

/** Collection window: the first tip of a run opens it, the batch goes out when it closes. */
export const COLLECT_WINDOW_MS = 10 * 60_000;
/** ...or earlier, if a collected tip kicks off within this time (no alert after kickoff). */
export const EARLY_RELEASE_BEFORE_KICKOFF_MS = 30 * 60_000;
/** At most this many automatic alerts of ONE kind per user per UTC day. */
export const DAILY_CAP_PER_KIND = 2;
/** Tips that became visible longer ago than this are never announced. */
export const VISIBLE_LOOKBACK_HOURS = 6;
/**
 * A batch stays deliverable this long, so a user inside quiet hours gets it
 * (merged with anything else still pending) when their quiet hours end.
 * Tips that have kicked off by then are dropped from the message.
 */
export const DELIVERY_WINDOW_HOURS = 12;

export interface ReleaseCandidate {
  visibleAt: Date;
  kickoffTime: Date;
}

/** Close the collection window? */
export function shouldRelease(
  candidates: ReadonlyArray<ReleaseCandidate>,
  now: Date,
): boolean {
  if (candidates.length === 0) return false;
  const t = now.getTime();
  const firstVisible = Math.min(
    ...candidates.map((c) => new Date(c.visibleAt).getTime()),
  );
  if (t - firstVisible >= COLLECT_WINDOW_MS) return true;
  const firstKickoff = Math.min(
    ...candidates.map((c) => new Date(c.kickoffTime).getTime()),
  );
  return firstKickoff - t <= EARLY_RELEASE_BEFORE_KICKOFF_MS;
}

export interface BatchTip {
  batchId: string;
  releasedAt: Date;
  id: string;
  match: string;
  kickoffTime: Date;
}

/**
 * What one user should be told about: tips from batches released after
 * `since` (their last alert of this kind, or when their device subscribed),
 * earliest kickoff first, plus the newest batch id (the dedupe anchor).
 */
export function pendingForUser(
  tips: ReadonlyArray<BatchTip>,
  since: Date,
): { tips: BatchTip[]; anchorBatchId: string } | null {
  const s = new Date(since).getTime();
  const mine = tips
    .filter((t) => new Date(t.releasedAt).getTime() > s)
    .sort(
      (a, b) =>
        new Date(a.kickoffTime).getTime() - new Date(b.kickoffTime).getTime() ||
        a.id.localeCompare(b.id),
    );
  if (mine.length === 0) return null;
  const newest = mine.reduce((a, b) => {
    const d =
      new Date(b.releasedAt).getTime() - new Date(a.releasedAt).getTime();
    return d > 0 || (d === 0 && b.batchId > a.batchId) ? b : a;
  });
  return { tips: mine, anchorBatchId: newest.batchId };
}

/** Dedupe key: one alert per user per (kind, newest batch covered). */
export function tipAlertDedupeKey(
  kind: TipAlertKind,
  anchorBatchId: string,
  userId: string,
): string {
  return `tips-${kind}:${anchorBatchId}:${userId}`;
}
