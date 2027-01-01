import { NotificationType } from './entities/notification-log.entity';

/**
 * Wire format of every push (JSON in the encrypted Web Push body). The
 * service worker reads exactly this. Keep it small (push services cap the
 * payload at ~4 KB) and free of sensitive data.
 */
export interface PushPayload {
  /** Schema version; bump only on breaking changes. */
  v: 1;
  type: NotificationType;
  title: string;
  body: string;
  /** Same-origin path to open on click, e.g. "/tips/abc". Never a full URL. */
  url: string;
  /** Collapse key: a newer push with the same tag replaces the old one. */
  tag: string;
  /** Epoch milliseconds when the notification was created. */
  timestamp: number;
}

export interface SendOptions {
  /** Seconds the push service may hold the message if the device is offline. */
  ttl: number;
  urgency: 'very-low' | 'low' | 'normal' | 'high';
}

export interface Built {
  payload: PushPayload;
  options: SendOptions;
}

/**
 * COPY RULES (betting-adjacent product):
 *  - neutral and informational: no urgency/pressure ("last chance", "don't
 *    miss out"), no loss framing, no promises or implied guarantees of winning;
 *  - never include emails, odds, picks or analysis (premium content must
 *    not transit third-party push services); the deep link is a bare path;
 *  - match names only where they are already public to anyone: the "new
 *    tips" alerts list fixtures, which the free feed and the public VIP
 *    teaser (match, league, kickoff) already show. Never the pick;
 *  - nothing aimed at or phrased for minors; the product is 18+ and pushes
 *    are only ever sent to opted-in signed-in users;
 *  - the opt-in UI should carry the responsible-gambling note (see
 *    BACKEND_CHANGES.md, "Web push").
 */
const now = () => Date.now();
const MAX_LISTED = 3;

/** "Port Vale vs Fleetwood" -> "Port Vale v Fleetwood", trimmed and capped. */
export function fixtureName(match: string): string {
  const s = String(match ?? '')
    // eslint-disable-next-line no-control-regex -- stripping control characters is the point
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+vs?\.?\s+/i, ' v ')
    .replace(/\s+/g, ' ')
    .trim();
  return s.length > 60 ? `${s.slice(0, 57).trimEnd()}...` : s;
}

export const copy = {
  kickoffReminder(tipId: string, predictionId: string): Built {
    return {
      payload: {
        v: 1,
        type: NotificationType.KICKOFF_REMINDER,
        title: 'Kickoff reminder',
        body: 'A match you made a prediction on starts in about an hour.',
        url: `/tips/${tipId}`,
        tag: `kickoff-${predictionId}`,
        timestamp: now(),
      },
      options: { ttl: 30 * 60, urgency: 'normal' },
    };
  },

  predictionSettled(args: {
    tipId: string;
    predictionId: string;
    status: 'correct' | 'incorrect' | 'void';
    points: number;
    winStreak: number;
  }): Built {
    const { status, points, winStreak } = args;
    let body: string;
    if (status === 'correct') {
      body = `Your prediction was correct. +${points} points.`;
      if (winStreak >= 2) body += ` Current streak: ${winStreak}.`;
    } else if (status === 'void') {
      body = 'A match you predicted was voided. No points were affected.';
    } else {
      body = 'Your prediction has been settled.';
    }
    return {
      payload: {
        v: 1,
        type: NotificationType.PREDICTION_SETTLED,
        title: 'Prediction settled',
        body,
        url: `/tips/${args.tipId}`,
        tag: `settled-${args.predictionId}`,
        timestamp: now(),
      },
      options: { ttl: 6 * 3600, urgency: 'low' },
    };
  },

  streakAtRisk(streak: number, utcDate: string): Built {
    return {
      payload: {
        v: 1,
        type: NotificationType.STREAK_AT_RISK,
        title: 'Daily check-in',
        body: `You have a ${streak}-day check-in streak. Check in today to continue it.`,
        url: '/',
        tag: `streak-${utcDate}`,
        timestamp: now(),
      },
      options: { ttl: 3 * 3600, urgency: 'low' },
    };
  },

  vipExpiring(daysLeft: number, subscriptionId: string): Built {
    const when = daysLeft <= 1 ? 'within a day' : `in about ${daysLeft} days`;
    return {
      payload: {
        v: 1,
        type: NotificationType.VIP_EXPIRING,
        title: 'VIP membership',
        body: `Your VIP access ends ${when}. You can renew from the plans page.`,
        url: '/vip/pricing',
        tag: `vip-expiring-${subscriptionId}`,
        timestamp: now(),
      },
      options: { ttl: 24 * 3600, urgency: 'low' },
    };
  },

  vipExpired(subscriptionId: string): Built {
    return {
      payload: {
        v: 1,
        type: NotificationType.VIP_EXPIRED,
        title: 'VIP membership',
        body: 'Your VIP access has ended. Plans are available whenever you want them.',
        url: '/vip/pricing',
        tag: `vip-expired-${subscriptionId}`,
        timestamp: now(),
      },
      options: { ttl: 24 * 3600, urgency: 'low' },
    };
  },

  newVipTips(count: number | null): Built {
    return {
      payload: {
        v: 1,
        type: NotificationType.NEW_VIP_TIPS,
        title: 'New VIP tips',
        body:
          count && count > 0
            ? `${count} new VIP tip${count === 1 ? ' is' : 's are'} available.`
            : 'New VIP tips are available.',
        url: '/tips/vip',
        tag: 'new-vip-tips',
        timestamp: now(),
      },
      options: { ttl: 2 * 3600, urgency: 'normal' },
    };
  },

  /**
   * Grouped "new tips are up" alert (automatic, NotificationTipAlertsService).
   * Lists at most 3 fixtures, then "and N more". NEVER the pick or odds: the
   * argument type only carries the fixture name.
   */
  newTips(
    kind: 'free' | 'vip',
    tips: ReadonlyArray<{ id: string; match: string }>,
  ): Built {
    const n = tips.length;
    const label = kind === 'vip' ? 'VIP' : 'free';
    const names = tips.slice(0, MAX_LISTED).map((t) => fixtureName(t.match));
    const more = n - names.length;
    const list =
      names.length <= 1
        ? (names[0] ?? '')
        : more > 0
          ? `${names.join(', ')} and ${more} more`
          : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
    const head =
      n === 1 ? `A new ${label} tip is up` : `${n} new ${label} tips are up`;
    const body = list ? `${head}: ${list}.` : `${head}.`;
    // one tip opens that tip (a locked VIP tip shows its paywall there); several open the list
    const url =
      n === 1 ? `/tips/${tips[0].id}` : kind === 'vip' ? '/tips/vip' : '/tips';
    return {
      payload: {
        v: 1,
        type:
          kind === 'vip'
            ? NotificationType.NEW_VIP_TIPS
            : NotificationType.NEW_FREE_TIPS,
        title: n === 1 ? `New ${label} tip` : `New ${label} tips`,
        body: body.slice(0, 280),
        url,
        tag: kind === 'vip' ? 'new-vip-tips' : 'new-free-tips',
        timestamp: now(),
      },
      options: { ttl: 3 * 3600, urgency: 'normal' },
    };
  },

  test(): Built {
    return {
      payload: {
        v: 1,
        type: NotificationType.TEST,
        title: 'Notifications are on',
        body: 'This is a test notification. You can change what you receive in settings.',
        url: '/',
        tag: 'test-notification',
        timestamp: now(),
      },
      options: { ttl: 5 * 60, urgency: 'high' },
    };
  },
};
