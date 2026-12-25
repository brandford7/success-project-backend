/**
 * Route path fragments whose unparsed request body must be preserved.
 *
 * Gateway webhook signatures are HMACs computed over the exact byte sequence
 * the gateway transmitted. `JSON.parse` followed by `JSON.stringify` does not
 * round-trip faithfully — key order, unicode escaping and number formatting
 * can all differ — so verifying a signature against a re-serialised body
 * produces false mismatches (and tempts the "just skip verification" bug this
 * codebase previously had).
 *
 * `main.ts` uses these fragments in the `json()` verify hook to stash
 * `req.rawBody` for matching requests only.
 */
export const WEBHOOK_RAW_BODY_PATHS: readonly string[] = [
  '/payments/webhook',
] as const;
