-- =============================================================================
-- ONE-OFF: backfill existing VIP users into `subscriptions`
--
--   *** REVIEW BEFORE RUNNING.  NEVER run on production without rehearsing on a
--   *** restored copy of the production backup first.  Not run by any npm script,
--   *** migration or deploy hook.
--
-- Why: before the subscriptions model, VIP was just users.isVip + vipExpiresAt.
-- Those users keep working (hasActiveVip() checks the date), but they have no
-- `subscriptions` row, so the hourly expiry sweep never manages them (their
-- isVip flag would stay stale-true after expiry) and they cannot cancel /
-- be audited. This creates one live subscription per currently-VIP user.
--
-- Prerequisites (run AFTER the schema delta and the 1794700000000 migration):
--   - tables `plans`, `subscriptions`, `subscription_audit_logs` exist
--   - unique index uq_subscriptions_one_live_per_user exists
--
-- Properties:
--   - Idempotent: users that already have a live subscription are skipped, so a
--     second run inserts nothing.
--   - Only touches users where isVip = true AND vipExpiresAt is in the future.
--   - Uses a hidden, zero-price 'legacy-vip' plan (isActive=false: it never
--     appears in GET /subscriptions/plans), 0 grace days, gateway 'admin'.
--   - Everything is in ONE transaction that ends in ROLLBACK by default.
--     Inspect the verification output, then change the last line to COMMIT.
-- =============================================================================

BEGIN;

-- 1. Hidden plan to hang migrated subscriptions on -----------------------------
INSERT INTO plans
  (code, name, "priceMinor", currency, interval, "intervalCount",
   features, "isActive", "isPopular", "graceDays")
VALUES
  ('legacy-vip', 'Legacy VIP (migrated)', 0, 'GHS', 'day', 1,
   '[]'::jsonb, false, false, 0)
ON CONFLICT (code) DO NOTHING;

-- 2. One live subscription per currently-VIP user ------------------------------
WITH inserted AS (
  INSERT INTO subscriptions
    ("userId", "planId", status,
     "currentPeriodStart", "currentPeriodEnd", "graceEndsAt",
     "autoRenew", gateway, "gatewayReference", "adminNote")
  SELECT
    u.id,
    p.id,
    'active',
    now(),                       -- start of the migrated period (informational)
    u."vipExpiresAt",            -- preserve exactly the date they were promised
    u."vipExpiresAt",            -- no extra grace for migrated users
    false,
    'admin',
    'legacy_backfill_' || u.id,
    'Backfilled from users.isVip / vipExpiresAt'
  FROM users u
  CROSS JOIN (SELECT id FROM plans WHERE code = 'legacy-vip') p
  WHERE u."isVip" = true
    AND u."vipExpiresAt" IS NOT NULL
    AND u."vipExpiresAt" > now()
    AND NOT EXISTS (
      SELECT 1 FROM subscriptions s
       WHERE s."userId" = u.id AND s.status IN ('active', 'past_due'))
  RETURNING id, "userId"
)
-- 3. Audit trail for each migrated row ------------------------------------------
INSERT INTO subscription_audit_logs ("userId", "subscriptionId", action, note)
SELECT "userId", id, 'admin_grant', 'Legacy VIP backfill (scripts/backfill-vip-subscriptions.sql)'
FROM inserted;

-- 4. REQUIRED: clear stale flags on users whose VIP already lapsed -----------
-- hasActiveVip() already treats them as non-VIP, but GET /users/vip/stats
-- counts the raw isVip column: the rehearsal showed 3 "active VIPs" for 1 real
-- one until this ran. Idempotent (a second run updates 0 rows); it runs inside
-- the same ROLLBACK-by-default transaction as everything else.
SELECT count(*) AS stale_flags_cleared FROM users
 WHERE "isVip" = true AND ("vipExpiresAt" IS NULL OR "vipExpiresAt" <= now());
UPDATE users SET "isVip" = false
 WHERE "isVip" = true AND ("vipExpiresAt" IS NULL OR "vipExpiresAt" <= now());

-- 5. Verification (read the output before committing) --------------------------
-- Every currently-VIP user must now have exactly one live subscription whose end
-- equals users.vipExpiresAt. Both of these must return 0 rows:
SELECT u.id, 'missing live subscription' AS problem
  FROM users u
 WHERE u."isVip" = true AND u."vipExpiresAt" > now()
   AND NOT EXISTS (SELECT 1 FROM subscriptions s
                    WHERE s."userId" = u.id AND s.status IN ('active','past_due'));

SELECT u.id, 'end date differs from users.vipExpiresAt' AS problem
  FROM users u
  JOIN subscriptions s ON s."userId" = u.id AND s.status IN ('active','past_due')
 WHERE u."isVip" = true AND u."vipExpiresAt" > now()
   AND s."currentPeriodEnd" <> u."vipExpiresAt"
   AND s."gatewayReference" = 'legacy_backfill_' || u.id;

SELECT count(*) AS migrated_users
  FROM subscriptions WHERE "gatewayReference" LIKE 'legacy_backfill_%';

-- Default is ROLLBACK so an accidental run changes nothing.
-- After reviewing the output above, replace ROLLBACK with COMMIT.
ROLLBACK;
