import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { TokenService, parseDuration } from './token.service';
import { RefreshTokenRevokeReason } from './entities/refresh-token.entity';
import { User } from '../users/entities/user.entity';

function makeUser(): User {
  const u = new User();
  Object.assign(u, {
    id: 'user-1',
    email: 'a@b.co',
    phoneNumber: null,
    roles: [{ name: 'user' }],
    tokenVersion: 3,
    lockedUntil: null,
  });
  return u;
}

describe('TokenService', () => {
  const config = {
    jwtSecret: 'x'.repeat(40),
    jwtIssuer: 'iss',
    jwtAudience: 'aud',
    jwtAccessTtl: '15m',
    jwtRefreshTtl: '30d',
  };

  function build(manager: any) {
    const jwt = { sign: jest.fn().mockReturnValue('signed.jwt') };
    const refreshRepo = { manager } as any;
    const dataSource = {
      transaction: jest.fn((cb: any) => cb(manager)),
    } as any;
    const service = new TokenService(
      refreshRepo,
      jwt as any,
      config as any,
      dataSource,
    );
    return { service, jwt };
  }

  describe('hashing', () => {
    it('stores a 64-char hex digest that is not the raw token', () => {
      const { service } = build({});
      const raw = service.generateOpaqueToken();
      const hash = service.hashToken(raw);
      expect(hash).toMatch(/^[0-9a-f]{64}$/);
      expect(hash).not.toContain(raw);
      expect(service.hashToken(raw)).toBe(hash);
    });

    it('generates unguessable, unique tokens', () => {
      const { service } = build({});
      const a = service.generateOpaqueToken();
      const b = service.generateOpaqueToken();
      expect(a).not.toBe(b);
      expect(a.length).toBeGreaterThanOrEqual(43); // 256 bits base64url
    });
  });

  describe('access token', () => {
    it('embeds tokenVersion, issuer, audience and a short numeric TTL', () => {
      const { service, jwt } = build({});
      service.signAccessToken(makeUser());
      const [payload, options] = jwt.sign.mock.calls[0];
      expect(payload.tv).toBe(3);
      expect(payload.sub).toBe('user-1');
      expect(options.issuer).toBe('iss');
      expect(options.audience).toBe('aud');
      expect(options.expiresIn).toBe(900);
    });

    it('carries the session (refresh family) id as sid when given, never otherwise', () => {
      const { service, jwt } = build({});
      service.signAccessToken(makeUser(), 'fam-9');
      service.signAccessToken(makeUser());
      expect(jwt.sign.mock.calls[0][0].sid).toBe('fam-9');
      expect('sid' in jwt.sign.mock.calls[1][0]).toBe(false);
    });
  });

  describe('rotate', () => {
    const tokenRow = (over: Record<string, unknown> = {}) => ({
      id: 'tok-1',
      userId: 'user-1',
      familyId: 'fam-1',
      expiresAt: new Date(Date.now() + 86_400_000),
      revokedAt: null,
      revokedReason: null,
      u_id: 'user-1',
      u_email: 'a@b.co',
      u_phoneNumber: null,
      u_tokenVersion: 3,
      u_isVip: false,
      u_vipExpiresAt: null,
      u_roles: [
        {
          id: 'r1',
          name: 'user',
          description: null,
          createdAt: '2026-01-01T00:00:00.000Z',
        },
      ],
      ...over,
    });

    it('rotates a live token in 3 statements: share-lock user, lock token+user, one CTE for successor + retire', async () => {
      const manager = {
        query: jest
          .fn()
          .mockResolvedValueOnce([]) // user FOR SHARE
          .mockResolvedValueOnce([tokenRow()]) // token FOR UPDATE + user + roles
          .mockResolvedValueOnce([]), // CTE
        getRepository: jest.fn(),
      };
      const { service } = build(manager);

      const result = await service.rotate('raw-token');

      expect(result.tokens.refreshToken).toBeDefined();
      expect(result.tokens.refreshToken).not.toBe('raw-token');
      expect(result.user.id).toBe('user-1');
      expect(result.user.tokenVersion).toBe(3);
      expect(manager.query).toHaveBeenCalledTimes(3);
      const [shareSql, shareParams] = manager.query.mock.calls[0];
      expect(shareSql).toContain('FOR SHARE');
      expect(shareParams).toEqual([service.hashToken('raw-token')]);
      // Lock order: the user row first, then the token row (FOR UPDATE OF rt).
      expect(manager.query.mock.calls[1][0]).toContain('FOR UPDATE OF rt');
      const [cteSql, cteParams] = manager.query.mock.calls[2];
      expect(cteSql).toContain('INSERT INTO "refresh_tokens"');
      expect(cteSql).toContain('"replacedById" = (SELECT "id" FROM ins)');
      // New token keeps the same family so reuse can revoke the lineage, the
      // old row is the one retired, and only the hash of the new token is stored.
      expect(cteParams[2]).toBe('fam-1');
      expect(cteParams[6]).toBe('tok-1');
      expect(cteParams[7]).toBe(RefreshTokenRevokeReason.ROTATED);
      expect(cteParams[1]).toBe(service.hashToken(result.tokens.refreshToken));
    });

    it('treats reuse of a rotated token as theft: revokes the whole family and rejects', async () => {
      const execute = jest.fn().mockResolvedValue({ affected: 2 });
      const set = jest.fn().mockReturnThis();
      const qb: any = {
        update: jest.fn().mockReturnThis(),
        set,
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        execute,
      };
      const refreshRepo = { createQueryBuilder: jest.fn().mockReturnValue(qb) };
      const manager = {
        getRepository: () => refreshRepo,
        query: jest
          .fn()
          .mockResolvedValueOnce([])
          .mockResolvedValueOnce([
            tokenRow({
              revokedAt: new Date(),
              revokedReason: RefreshTokenRevokeReason.ROTATED,
            }),
          ]),
      };
      const { service } = build(manager);

      await expect(service.rotate('stolen')).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      expect(set).toHaveBeenCalledWith(
        expect.objectContaining({
          revokedReason: RefreshTokenRevokeReason.REUSE_DETECTED,
        }),
      );
      expect(qb.where).toHaveBeenCalledWith('familyId = :familyId', {
        familyId: 'fam-1',
      });
      expect(execute).toHaveBeenCalled();
      // No successor is ever issued on reuse.
      expect(manager.query).toHaveBeenCalledTimes(2);
    });

    it('rejects unknown tokens without writing anything', async () => {
      const manager = {
        getRepository: jest.fn(),
        query: jest.fn().mockResolvedValue([]),
      };
      const { service } = build(manager);
      await expect(service.rotate('nope')).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
      expect(manager.query).toHaveBeenCalledTimes(2);
    });

    it('rejects expired tokens', async () => {
      const manager = {
        getRepository: jest.fn(),
        query: jest
          .fn()
          .mockResolvedValueOnce([])
          .mockResolvedValueOnce([
            tokenRow({ expiresAt: new Date(Date.now() - 1) }),
          ]),
      };
      const { service } = build(manager);
      await expect(service.rotate('old')).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
      expect(manager.query).toHaveBeenCalledTimes(2);
    });

    it('revokes the token and rejects when its user no longer exists', async () => {
      const update = jest.fn().mockResolvedValue({});
      const manager = {
        getRepository: () => ({ update }),
        query: jest
          .fn()
          .mockResolvedValueOnce([])
          .mockResolvedValueOnce([tokenRow({ u_id: null })]),
      };
      const { service } = build(manager);
      await expect(service.rotate('orphan')).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
      expect(update).toHaveBeenCalledWith(
        { id: 'tok-1' },
        expect.objectContaining({
          revokedReason: RefreshTokenRevokeReason.ADMIN_REVOKED,
        }),
      );
    });
  });

  describe('parseDuration', () => {
    it.each([
      ['900', 900],
      ['15m', 900],
      ['2h', 7200],
      ['30d', 2_592_000],
      ['45s', 45],
    ])('%s -> %i seconds', (input, expected) => {
      expect(parseDuration(input)).toBe(expected);
    });

    it('rejects garbage', () => {
      expect(() => parseDuration('soon')).toThrow(/Invalid duration/);
    });
  });
});
