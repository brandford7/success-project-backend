/** The product name, used in every user-facing string the backend produces. */
export const BRAND_NAME = 'Success Secrets Bet';

/** Free, multilingual online gambling support open to every country (run by the charity Gordon Moody). */
export const INTERNATIONAL_HELP_URL = 'https://www.gamblingtherapy.org';

/**
 * Responsible-gambling line for every email footer. Tips are opinions, never
 * a promise of winnings, and the service is for adults only. Readers live in
 * many countries (South Asia, Africa, Europe), so it points to an
 * international free service rather than a single country's helpline.
 */
export const RESPONSIBLE_GAMBLING_NOTE =
  '18+ only. Tips and predictions are opinions, not guarantees: never stake more than you can afford to lose. Need help? Gambling Therapy offers free, confidential support in many languages at gamblingtherapy.org.';

/**
 * Email footer HTML: the note with gamblingtherapy.org linked, plus a link to
 * the site's responsible-gambling page (help by region) when the frontend URL
 * is a valid http(s) URL.
 */
export function responsibleGamblingFooterHtml(
  frontendUrl?: string | null,
): string {
  const note = RESPONSIBLE_GAMBLING_NOTE.replace(
    'gamblingtherapy.org',
    `<a href="${INTERNATIONAL_HELP_URL}" style="color:inherit;">gamblingtherapy.org</a>`,
  );
  const base = (frontendUrl ?? '').trim().replace(/\/+$/, '');
  if (!/^https?:\/\/[^\s"'<>]+$/i.test(base)) return note;
  return `${note} <a href="${base}/responsible-gambling" style="color:inherit;">More help by country</a>.`;
}
