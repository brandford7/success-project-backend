/**
 * THE single source of truth for "may this user see VIP content right now".
 *
 * VIP access = a live subscription (`active`, or `past_due` while still inside
 * its grace period) whose access window has not ended:
 *   now < (graceEndsAt ?? currentPeriodEnd).
 * This is exactly `Subscription.isActiveNow()`, applied to the snapshot the
 * auth lookup loads with every request, so a past-due member keeps access for
 * the whole grace period (the profile says "VIP stays on until <grace end>"
 * and the guards now agree).
 *
 * Fallback when no snapshot was loaded (a user object that did not come from
 * the auth lookup): the denormalised `users.isVip` / `vipExpiresAt` cache.
 */
export interface VipAccessSnapshot {
  status: string;
  currentPeriodEnd: Date;
  graceEndsAt: Date | null;
}

export interface EntitlementSubject {
  isVip: boolean;
  vipExpiresAt: Date | null;
  /** undefined = not loaded; null = loaded, no live subscription. */
  vipAccess?: VipAccessSnapshot | null;
}

const LIVE = new Set(['active', 'past_due']);

export function vipAccessEndsAt(s: VipAccessSnapshot): Date {
  return new Date(s.graceEndsAt ?? s.currentPeriodEnd);
}

export function hasVipAccess(
  user: EntitlementSubject,
  now: Date = new Date(),
): boolean {
  if (user.vipAccess !== undefined) {
    const s = user.vipAccess;
    return !!s && LIVE.has(s.status) && now < vipAccessEndsAt(s);
  }
  return (
    !!user.isVip && !!user.vipExpiresAt && now < new Date(user.vipExpiresAt)
  );
}

/** True while a past-due subscription is inside its grace window (UI: "Update payment"). */
export function isInGrace(
  user: EntitlementSubject,
  now: Date = new Date(),
): boolean {
  const s = user.vipAccess;
  return !!s && s.status === 'past_due' && now < vipAccessEndsAt(s);
}

/** Shape shown to clients (users/me, admin user lists). */
export interface SubscriptionSummary {
  status: string;
  currentPeriodEnd: Date;
  accessEndsAt: Date;
  inGrace: boolean;
}

export function summarizeSubscription(
  snapshot: VipAccessSnapshot | null | undefined,
  now: Date = new Date(),
): SubscriptionSummary | null {
  if (!snapshot) return null;
  const accessEndsAt = vipAccessEndsAt(snapshot);
  return {
    status: snapshot.status,
    currentPeriodEnd: new Date(snapshot.currentPeriodEnd),
    accessEndsAt,
    inGrace: snapshot.status === 'past_due' && now < accessEndsAt,
  };
}
