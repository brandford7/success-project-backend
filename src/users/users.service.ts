import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { User } from './entities/user.entity';
import {
  summarizeSubscription,
  type SubscriptionSummary,
} from '../subscriptions/entitlement';
import {
  AUTH_ROLES_LATERAL_SQL,
  AUTH_VIP_LATERAL_SQL,
  authUserColumnsSql,
  toAuthUser,
} from './auth-user.mapper';
import { RolesService } from '../role/role.service';
import { Role } from '../role/entities/role.entity';
import { PaginatedResponse } from '../common/interfaces/paginated-response.interface';
import { UpdateUserRolesDto } from './dto/update-user-roles.dto';
import { CreateUserDto } from './dto/create-user.dto';
import { normalizePhone, phoneLookupCandidates } from '../common/phone';

/**
 * Roles that can never be granted through a user-controlled path (self
 * registration or self profile update). `admin` is the obvious one; kept as
 * an explicit list (rather than "everything except 'user'") so adding a new
 * privileged role later defaults to blocked, not allowed.
 */
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const SELF_SERVICE_FORBIDDEN_ROLES = new Set(['admin']);

@Injectable()
export class UsersService {
  constructor(
    @InjectRepository(User)
    private readonly userRepository: Repository<User>,
    private readonly rolesService: RolesService,
  ) {}

  async findByEmail(email: string): Promise<User | null> {
    return this.userRepository.findOne({
      where: { email },
      relations: ['roles'],
    });
  }

  /**
   * Looks a number up in its canonical E.164 form (how new accounts store it)
   * and, when different, as typed (older rows stored the raw input), so a
   * number cannot be registered twice in two spellings.
   */
  async findByPhone(phoneNumber: string): Promise<User | null> {
    const candidates = phoneLookupCandidates(phoneNumber);
    if (!candidates.length) return null;
    return this.userRepository.findOne({
      where: candidates.map((p) => ({ phoneNumber: p })),
      relations: ['roles'],
    });
  }

  /**
   * Hot-path lookup used by the JWT strategy on EVERY authenticated request.
   *
   * `findById` goes through TypeORM's relation hydrator (join aliases, eager
   * + explicit relation merge, entity transformer), which measured ~4-5 ms of
   * CPU per call under load against ~0.6 ms of database time, and so capped
   * every authenticated endpoint at ~150 req/s per process. This performs the
   * same read in one statement and builds the same `User`/`Role` instances
   * (select:false columns - password, lockedUntil, failedLoginAttempts - stay
   * unloaded, exactly as before). Always fresh (no cache): role, tokenVersion
   * and VIP changes apply to the very next request. Returns null (-> 401) for
   * an unknown user or malformed id instead of a 404/500.
   */
  async findAuthUser(id: string): Promise<User | null> {
    if (!UUID_RE.test(id)) return null;
    const rows: Array<Record<string, unknown>> =
      await this.userRepository.query(
        `SELECT ${authUserColumnsSql('u')}, rr."roles", sv."vip"
           FROM "users" u
           ${AUTH_ROLES_LATERAL_SQL}
           ${AUTH_VIP_LATERAL_SQL}
          WHERE u."id" = $1`,
        [id],
      );
    const row = rows[0];
    return row ? toAuthUser(row) : null;
  }

  async findById(id: string): Promise<User> {
    const user = await this.userRepository.findOne({
      where: { id },
      relations: ['roles'],
    });

    if (!user) {
      throw new NotFoundException(`User with ID "${id}" not found`);
    }

    return user;
  }

  async create(createUserDto: CreateUserDto): Promise<User> {
    const {
      email,
      phoneNumber,
      password,
      roleNames = ['user'],
    } = createUserDto;

    // Defence in depth: even though AuthService.register never forwards a
    // caller-supplied roleNames, this is the layer that would also catch an
    // admin-facing "create user" endpoint trying to hand out `admin` for a
    // self-service flow. Legitimate admin creation goes through
    // `updateUserRoles` / `addRoleToUser`, which are already `@Roles('admin')`
    // gated at the controller.
    if (roleNames.some((r) => SELF_SERVICE_FORBIDDEN_ROLES.has(r))) {
      throw new BadRequestException(
        `Role(s) ${roleNames.filter((r) => SELF_SERVICE_FORBIDDEN_ROLES.has(r)).join(', ')} cannot be assigned at creation time`,
      );
    }

    if (email) {
      const existingUser = await this.findByEmail(email);
      if (existingUser) {
        throw new ConflictException('User with this email already exists');
      }
    }

    if (phoneNumber) {
      const existingUser = await this.findByPhone(phoneNumber);
      if (existingUser) {
        throw new ConflictException(
          'User with this phone number already exists',
        );
      }
    }

    const roles = await this.rolesService.findByNames(roleNames);

    const user = this.userRepository.create({
      email,
      // canonical E.164 when it parses (the DTOs already normalise; this
      // covers internal callers), so uniqueness holds across spellings
      phoneNumber: phoneNumber
        ? (normalizePhone(phoneNumber) ?? phoneNumber.trim())
        : phoneNumber,
      password, // Caller is responsible for hashing before this point.
      roles,
    });

    return this.userRepository.save(user);
  }

  async save(user: User): Promise<User> {
    return this.userRepository.save(user);
  }

  async getAllUsers(options: {
    page: number;
    limit: number;
    search?: string;
  }): Promise<PaginatedResponse<User>> {
    const { page, limit, search } = options;

    // Three plain queries instead of one join + TypeORM's "distinct ids"
    // pagination: the page of users (no join, LIMIT/OFFSET), the count, and
    // the roles of just those users.
    const qb = this.userRepository.createQueryBuilder('user');
    if (search && search.trim().length > 0) {
      qb.where('(user.email ILIKE :search OR user.phoneNumber ILIKE :search)', {
        search: `%${search}%`,
      });
    }

    const [pageRows, total] = await Promise.all([
      qb
        .clone()
        .orderBy('user.createdAt', 'DESC')
        .addOrderBy('user.id', 'ASC')
        .limit(limit)
        .offset((page - 1) * limit)
        .getMany(),
      qb.clone().getCount(),
    ]);

    const rolesByUser = new Map<string, Role[]>();
    if (pageRows.length > 0) {
      const withRoles = await this.userRepository.find({
        where: { id: In(pageRows.map((u) => u.id)) },
        relations: ['roles'],
        select: { id: true },
      });
      for (const u of withRoles) rolesByUser.set(u.id, u.roles ?? []);
    }

    const subs = await this.subscriptionSummaries(pageRows.map((u) => u.id));
    const transformedData = pageRows.map((user) => ({
      ...user,
      roles: (rolesByUser.get(user.id) ?? []).map((role) => role.name),
      subscription: subs.get(user.id) ?? null,
    }));

    return {
      data: transformedData as unknown as User[],
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  async searchUsers(query: string): Promise<User[]> {
    if (!query || query.length < 2) {
      return [];
    }

    const users = await this.userRepository
      .createQueryBuilder('user')
      .leftJoinAndSelect('user.roles', 'roles')
      .where('user.email ILIKE :query', { query: `%${query}%` })
      .orWhere('user.phoneNumber ILIKE :query', { query: `%${query}%` })
      .take(10)
      .getMany();
    const subs = await this.subscriptionSummaries(users.map((u) => u.id));
    return users.map((u) =>
      Object.assign(u, { subscription: subs.get(u.id) ?? null }),
    );
  }

  /** Admin: one user with roles and the live subscription summary (user drawer). */
  async getAdminUser(id: string) {
    const user = await this.userRepository.findOne({
      where: { id },
      relations: ['roles'],
    });
    if (!user) throw new NotFoundException(`User with ID "${id}" not found`);
    const subs = await this.subscriptionSummaries([id]);
    return {
      ...user,
      roles: (user.roles ?? []).map((r) => r.name),
      subscription: subs.get(id) ?? null,
    };
  }

  /**
   * Live subscription (active / past_due) summary for a page of users, in ONE
   * query (no N+1), through the shared entitlement helper, so the admin list
   * can show "Past due, VIP until <grace end>" instead of the raw cache.
   */
  private async subscriptionSummaries(
    userIds: string[],
  ): Promise<Map<string, AdminSubscriptionSummary | null>> {
    const out = new Map<string, AdminSubscriptionSummary | null>();
    if (userIds.length === 0) return out;
    const rows: Array<{
      userId: string;
      status: string;
      currentPeriodEnd: Date;
      graceEndsAt: Date | null;
      planName: string | null;
    }> = await this.userRepository.query(
      `SELECT DISTINCT ON (s."userId") s."userId", s.status::text AS status,
              s."currentPeriodEnd", s."graceEndsAt",
              p.name AS "planName"
         FROM subscriptions s
         LEFT JOIN plans p ON p.id = s."planId"
        WHERE s."userId" = ANY($1::uuid[])
          AND s.status IN ('active', 'past_due')
        ORDER BY s."userId", s."currentPeriodEnd" DESC`,
      [userIds],
    );
    for (const r of rows) {
      const summary = summarizeSubscription(r);
      out.set(r.userId, summary ? { ...summary, planName: r.planName } : null);
    }
    return out;
  }

  // ===========================================================================
  // Role management
  //
  // VIP grant/extend/revoke moved to SubscriptionsService — see
  // src/subscriptions/subscriptions.service.ts. The flat `isVip`/
  // `vipExpiresAt` columns on this entity are now a read-only cache written
  // only from there.
  // ===========================================================================

  async updateUserRoles(
    userId: string,
    updateUserRolesDto: UpdateUserRolesDto,
  ): Promise<User> {
    const { roleNames } = updateUserRolesDto;

    const user = await this.findById(userId);
    const roles = await this.rolesService.findByNames(roleNames);

    user.roles = roles;

    return this.userRepository.save(user);
  }

  async addRoleToUser(userId: string, roleName: string): Promise<User> {
    const user = await this.findById(userId);

    if (user.roles.some((role) => role.name === roleName)) {
      return user;
    }

    const role = await this.rolesService.findByName(roleName);

    if (!role) {
      throw new NotFoundException(`Role "${roleName}" not found`);
    }

    user.roles.push(role);

    return this.userRepository.save(user);
  }

  async removeRoleFromUser(userId: string, roleName: string): Promise<User> {
    const user = await this.findById(userId);

    if (user.roles.length === 1) {
      throw new BadRequestException('User must have at least one role');
    }

    user.roles = user.roles.filter((role) => role.name !== roleName);

    return this.userRepository.save(user);
  }
}

export type AdminSubscriptionSummary = SubscriptionSummary & {
  planName: string | null;
};
