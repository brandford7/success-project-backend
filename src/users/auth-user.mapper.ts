import { User } from './entities/user.entity';
import { Role } from '../role/entities/role.entity';
import type { VipAccessSnapshot } from '../subscriptions/entitlement';

/** Role shape produced by the `json_build_object(...)` in the auth queries. */
interface RawRole {
  id: string;
  name: string;
  description: string | null;
  createdAt: string;
}

/**
 * Builds a real `User` (with real `Role` instances) from a raw SQL row.
 *
 * Shared by the JWT hot-path lookup (`UsersService.findAuthUser`) and the
 * refresh-token rotation query, which both read the user and its roles in a
 * single statement instead of going through TypeORM's relation hydrator.
 * `prefix` lets a joined row carry user columns as `u_id`, `u_email`, ...
 *
 * The password hash and the lockout columns are never selected by those
 * queries, so they stay unloaded exactly as with `findOne` (`select: false`).
 */
export function toAuthUser(
  row: Record<string, unknown>,
  prefix = '',
  rolesKey = `${prefix}roles`,
  vipKey = `${prefix}vip`,
): User {
  const columns = [
    'id',
    'email',
    'phoneNumber',
    'tokenVersion',
    'emailVerifiedAt',
    'lastLoginAt',
    'isVip',
    'vipExpiresAt',
    'createdAt',
    'updatedAt',
  ];
  const user = new User();
  const target = user as unknown as Record<string, unknown>;
  for (const c of columns) target[c] = row[`${prefix}${c}`];
  const roles = (row[rolesKey] as RawRole[] | null) ?? [];
  user.roles = roles.map((r) =>
    Object.assign(new Role(), r, { createdAt: new Date(r.createdAt) }),
  );
  if (vipKey in row) {
    const v = row[vipKey] as {
      status: string;
      currentPeriodEnd: string;
      graceEndsAt: string | null;
    } | null;
    user.vipAccess = v
      ? ({
          status: v.status,
          currentPeriodEnd: new Date(v.currentPeriodEnd),
          graceEndsAt: v.graceEndsAt ? new Date(v.graceEndsAt) : null,
        } satisfies VipAccessSnapshot)
      : null;
  }
  return user;
}

/** SQL column list matching `toAuthUser`, with an optional alias prefix. */
export function authUserColumnsSql(alias: string, prefix = ''): string {
  return [
    'id',
    'email',
    'phoneNumber',
    'tokenVersion',
    'emailVerifiedAt',
    'lastLoginAt',
    'isVip',
    'vipExpiresAt',
    'createdAt',
    'updatedAt',
  ]
    .map((c) => `${alias}."${c}" AS "${prefix}${c}"`)
    .join(', ');
}

/** `LEFT JOIN LATERAL` fragment yielding a `roles` JSON array for user alias `u`. */
export const AUTH_ROLES_LATERAL_SQL = `LEFT JOIN LATERAL (
    SELECT COALESCE(json_agg(json_build_object(
             'id', r."id", 'name', r."name",
             'description', r."description", 'createdAt', r."createdAt")),
           '[]'::json) AS "roles"
      FROM "user_roles" ur
      JOIN "roles" r ON r."id" = ur."role_id"
     WHERE ur."user_id" = u."id"
  ) rr ON true`;

/**
 * `LEFT JOIN LATERAL` fragment yielding the user's live subscription (`vip`
 * JSON or NULL) for user alias `u`; served by uq_subscriptions_one_live_per_user.
 */
export const AUTH_VIP_LATERAL_SQL = `LEFT JOIN LATERAL (
    SELECT json_build_object(
             'status', s."status",
             'currentPeriodEnd', s."currentPeriodEnd",
             'graceEndsAt', s."graceEndsAt") AS "vip"
      FROM "subscriptions" s
     WHERE s."userId" = u."id" AND s."status" IN ('active', 'past_due')
     ORDER BY s."currentPeriodEnd" DESC
     LIMIT 1
  ) sv ON true`;
