import 'reflect-metadata';
import { HttpException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { rateLimitIp } from './client-ip';
import { AllExceptionsFilter } from './filters/all-exceptions.filter';
import { RateLimitedException } from './keyed-rate-limiter';
import { SubmitPredictionDto } from '../gamification/dto/submit-prediction.dto';
import { TipsService } from '../tips/tips.service';
import { TipStatus } from '../tips/entities/tip.entity';
import { UsersService } from '../users/users.service';
import { User } from '../users/entities/user.entity';

describe('rateLimitIp (SSR forwarding)', () => {
  const SECRET = 'k'.repeat(40);
  const req = (h: Record<string, string>, ip = '10.0.0.5') =>
    ({ headers: h, ip }) as any;

  it('uses the forwarded visitor IP only with the exact secret', () => {
    expect(
      rateLimitIp(
        req({ 'x-ssr-auth': SECRET, 'x-ssr-client-ip': '41.66.1.2' }),
        SECRET,
      ),
    ).toBe('41.66.1.2');
  });
  it('ignores the header with a wrong/missing secret or when no secret is configured', () => {
    const h = { 'x-ssr-auth': 'nope', 'x-ssr-client-ip': '41.66.1.2' };
    expect(rateLimitIp(req(h), SECRET)).toBe('10.0.0.5');
    expect(rateLimitIp(req({ 'x-ssr-client-ip': '41.66.1.2' }), SECRET)).toBe(
      '10.0.0.5',
    );
    expect(
      rateLimitIp(
        req({ 'x-ssr-auth': SECRET, 'x-ssr-client-ip': '41.66.1.2' }),
        undefined,
      ),
    ).toBe('10.0.0.5');
  });
  it('a valid secret with a garbage IP gets a separate SSR bucket, never trusted text', () => {
    expect(
      rateLimitIp(
        req({ 'x-ssr-auth': SECRET, 'x-ssr-client-ip': '1.2.3.4, evil' }),
        SECRET,
      ),
    ).toBe('ssr-unknown-client');
  });
});

describe('429 responses (ERR-05)', () => {
  function run(e: unknown, headers: Record<string, string> = {}) {
    const json = jest.fn();
    const h: Record<string, string> = { ...headers };
    const host: any = {
      switchToHttp: () => ({
        getResponse: () => ({
          status: () => ({ json }),
          getHeader: (k: string) => h[k],
          setHeader: (k: string, v: string) => (h[k] = v),
        }),
        getRequest: () => ({ method: 'POST', url: '/api/auth/login' }),
      }),
    };
    new AllExceptionsFilter().catch(e, host);
    return { body: json.mock.calls[0][0], headers: h };
  }
  it('replaces "ThrottlerException: Too Many Requests" with a friendly message and Retry-After', () => {
    const { body, headers } = run(
      new HttpException('ThrottlerException: Too Many Requests', 429),
      { 'Retry-After-short': '20' },
    );
    expect(body.message).toBe(
      'Too many requests. Please wait 20 seconds and try again.',
    );
    expect(body.error).toBe('Too Many Requests');
    expect(headers['Retry-After']).toBe('20');
  });
  it('singular wording for 1 second', () => {
    expect(run(new RateLimitedException(1)).body.message).toBe(
      'Too many requests. Please wait 1 second and try again.',
    );
  });
});

describe('predictions (PRED-09)', () => {
  const check = (o: unknown) =>
    validateSync(plainToInstance(SubmitPredictionDto, o));
  it('rejects "void" with a clear message, accepts win/lose', () => {
    const tipId = '7d444840-9dc0-41d4-8a8d-5cb1b1b1b1b1';
    const errs = check({ tipId, predictedOutcome: 'void' });
    expect(JSON.stringify(errs)).toContain('a void call can never earn points');
    expect(check({ tipId, predictedOutcome: 'win' })).toHaveLength(0);
    expect(check({ tipId, predictedOutcome: 'lose' })).toHaveLength(0);
  });
});

function tipsWith(rawCounts: unknown[], recent: unknown[]) {
  const qbs: any[] = [];
  const repo: any = {
    createQueryBuilder: jest.fn(() => {
      const qb: any = {
        calls: [] as unknown[][],
        select: jest.fn().mockReturnThis(),
        addSelect: jest.fn().mockReturnThis(),
        where: jest.fn(function (...a: unknown[]) {
          qb.calls.push(a);
          return qb;
        }),
        andWhere: jest.fn(function (...a: unknown[]) {
          qb.calls.push(a);
          return qb;
        }),
        groupBy: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        addOrderBy: jest.fn().mockReturnThis(),
        limit: jest.fn().mockReturnThis(),
        offset: jest.fn().mockReturnThis(),
        clone: jest.fn().mockReturnThis(),
        getCount: jest.fn().mockResolvedValue(0),
        getRawMany: jest.fn().mockResolvedValue(rawCounts),
        getMany: jest.fn().mockResolvedValue(recent),
      };
      qbs.push(qb);
      return qb;
    }),
  };
  const store = new Map<string, unknown>();
  const cache: any = {
    get: (k: string) => Promise.resolve(store.get(k)),
    set: (k: string, v: unknown) => Promise.resolve(void store.set(k, v)),
  };
  return { svc: new TipsService(repo, {} as any, {} as any, cache), qbs, repo };
}

describe('GET /tips/record', () => {
  const counts = [
    { status: TipStatus.WON, count: 7 },
    { status: TipStatus.LOST, count: 3 },
    { status: TipStatus.VOID, count: 1 },
  ];
  const recent = [
    {
      id: 't1',
      status: TipStatus.WON,
      kickoffTime: new Date('2026-12-20'),
      match: 'A vs B',
      reasoning: 'x',
      pick: 'Home',
    },
  ];
  it('returns counts + recent (no pick/reasoning), free-only for anonymous callers even with access=all', async () => {
    const { svc, qbs } = tipsWith(counts, recent);
    const r = await svc.getRecord('all', 10, undefined);
    expect(r).toEqual({
      access: 'free',
      won: 7,
      lost: 3,
      void: 1,
      total: 11,
      recent: [
        {
          id: 't1',
          status: 'won',
          kickoffTime: new Date('2026-12-20'),
          match: 'A vs B',
        },
      ],
    });
    for (const qb of qbs) {
      expect(qb.calls.map((c: unknown[]) => String(c[0]))).toContain(
        'tip.isVip = false',
      );
    }
  });
  it('VIP/admin may count everything; cached between calls', async () => {
    const { svc, qbs, repo } = tipsWith(counts, recent);
    const admin = Object.assign(new User(), { roles: [{ name: 'admin' }] });
    const r = await svc.getRecord('all', 5, admin);
    expect(r.access).toBe('all');
    expect(qbs[0].calls.map((c: unknown[]) => String(c[0]))).not.toContain(
      'tip.isVip = false',
    );
    await svc.getRecord('all', 5, admin);
    expect(repo.createQueryBuilder).toHaveBeenCalledTimes(2);
  });
});

describe('league filter is exact (FLT-06)', () => {
  it('"Premier League" is matched exactly, case-insensitively (no % wildcards)', async () => {
    const { svc, qbs } = tipsWith([], []);
    await svc.findAll({ league: 'Premier League' });
    expect(qbs[0].calls).toContainEqual([
      'tip.league ILIKE :league',
      { league: 'Premier League' },
    ]);
  });
});

describe('admin GET /users/:id (ADM-18)', () => {
  it('returns roles + subscription summary with plan name', async () => {
    const repo: any = {
      findOne: jest.fn().mockResolvedValue({
        id: 'u1',
        email: 'a@x.co',
        roles: [{ name: 'user' }],
      }),
      query: jest.fn().mockResolvedValue([
        {
          userId: 'u1',
          status: 'active',
          currentPeriodEnd: new Date(Date.now() + 86_400_000),
          graceEndsAt: null,
          planName: 'Monthly VIP',
        },
      ]),
    };
    const u: any = await new UsersService(repo, {} as any).getAdminUser('u1');
    expect(u.roles).toEqual(['user']);
    expect(u.subscription).toMatchObject({
      status: 'active',
      inGrace: false,
      planName: 'Monthly VIP',
    });
    expect(String(repo.query.mock.calls[0][0])).toContain('LEFT JOIN plans');
  });
});
