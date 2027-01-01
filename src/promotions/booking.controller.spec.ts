import 'reflect-metadata';
import {
  BookingCodesController,
  RewardClaimsController,
} from './booking.controller';

const config: any = { ssrProxySecret: undefined, trustCfIpCountry: true };
const req: any = { headers: { 'cf-ipcountry': 'GH' }, ip: '41.66.1.2' };
const FUTURE = new Date(Date.now() + 86_400_000);

describe('BookingCodesController', () => {
  it('a guest and a member without VIP are asked for as non-VIP', async () => {
    const svc: any = { listSlips: jest.fn().mockResolvedValue({ slips: [] }) };
    const ctrl = new BookingCodesController(svc, config);
    await ctrl.list({ placement: 'vip' } as any, req, null);
    await ctrl.list({ placement: 'home' } as any, req, {
      isVip: false,
      vipExpiresAt: null,
      vipAccess: null,
    } as any);
    // stale cache flag but no live subscription snapshot: still not VIP
    await ctrl.list({ placement: 'vip' } as any, req, {
      isVip: true,
      vipExpiresAt: FUTURE,
      vipAccess: null,
    } as any);
    for (const call of svc.listSlips.mock.calls) {
      expect(call[0].vip).toBe(false);
    }
    expect(svc.listSlips.mock.calls[0][0]).toMatchObject({
      placement: 'vip',
      country: 'GH',
      tipId: null,
    });
  });

  it('a live VIP member is asked for as VIP', async () => {
    const svc: any = { listSlips: jest.fn().mockResolvedValue({ slips: [] }) };
    await new BookingCodesController(svc, config).list(
      { placement: 'vip' } as any,
      req,
      {
        isVip: true,
        vipExpiresAt: FUTURE,
        vipAccess: {
          status: 'active',
          currentPeriodEnd: FUTURE,
          graceEndsAt: null,
        },
      } as any,
    );
    expect(svc.listSlips.mock.calls[0][0].vip).toBe(true);
  });
});

describe('RewardClaimsController', () => {
  it('submitting a claim is rate limited', () => {
    const keys = Reflect.getMetadataKeys(
      RewardClaimsController.prototype.submit,
    ).filter((k: unknown) => String(k).startsWith('THROTTLER:LIMIT'));
    expect(keys).toContain('THROTTLER:LIMITdefault');
    expect(
      Reflect.getMetadata(
        'THROTTLER:LIMITdefault',
        RewardClaimsController.prototype.submit,
      ),
    ).toBe(20);
  });

  it('claims are always for the signed-in user', async () => {
    const svc: any = {
      submit: jest.fn().mockResolvedValue({}),
      mine: jest.fn().mockResolvedValue({ items: [] }),
    };
    const ctrl = new RewardClaimsController(svc);
    await ctrl.submit(
      { id: 'u1' } as any,
      {
        partnerId: 'p',
        accountId: '123',
      } as any,
    );
    await ctrl.myClaims({ id: 'u1' } as any);
    expect(svc.submit.mock.calls[0][0]).toEqual({ id: 'u1' });
    expect(svc.mine).toHaveBeenCalledWith('u1');
  });
});
