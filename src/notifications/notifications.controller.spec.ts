import 'reflect-metadata';
import { NotificationsController } from './notifications.controller';
import { IS_PUBLIC_KEY } from '../common/decorators/public.decorator';
import { ROLES_KEY } from '../common/decorators/roles.decorator';

const proto: any = NotificationsController.prototype;
const user = { id: 'u1' } as any;

function build() {
  const service: any = {
    getConfig: jest.fn().mockReturnValue({ enabled: false, publicKey: null }),
    subscribe: jest.fn().mockResolvedValue({}),
    unsubscribe: jest.fn().mockResolvedValue(undefined),
    listSubscriptions: jest.fn().mockResolvedValue([]),
    getPreferences: jest.fn().mockResolvedValue({}),
    updatePreferences: jest.fn().mockResolvedValue({}),
    sendTest: jest.fn().mockResolvedValue({ devices: 0, delivered: 0 }),
    broadcastNewVipTips: jest
      .fn()
      .mockResolvedValue({ batchId: 'b', audience: 0 }),
  };
  return { controller: new NotificationsController(service), service };
}

describe('NotificationsController', () => {
  it('only /config is public; everything else requires a JWT', () => {
    for (const h of [
      'subscribe',
      'unsubscribe',
      'list',
      'getPreferences',
      'updatePreferences',
      'test',
      'broadcast',
    ]) {
      expect(Reflect.getMetadata(IS_PUBLIC_KEY, proto[h])).toBeUndefined();
    }
    expect(Reflect.getMetadata(IS_PUBLIC_KEY, proto.config)).toBe(true);
  });

  it('the broadcast is admin-only', () => {
    expect(Reflect.getMetadata(ROLES_KEY, proto.broadcast)).toEqual(['admin']);
  });

  it('always acts on the AUTHENTICATED user, never an id from the request', async () => {
    const { controller, service } = build();
    const dto: any = {
      endpoint: 'https://fcm.googleapis.com/x',
      keys: { p256dh: 'a', auth: 'b' },
    };
    await controller.subscribe(user, dto, 'UA/1.0');
    expect(service.subscribe).toHaveBeenCalledWith('u1', dto, 'UA/1.0');
    await controller.unsubscribe(user, {
      endpoint: 'https://fcm.googleapis.com/x',
    });
    expect(service.unsubscribe).toHaveBeenCalledWith(
      'u1',
      'https://fcm.googleapis.com/x',
    );
    await controller.list(user);
    await controller.getPreferences(user);
    await controller.updatePreferences(user, { timezone: 'UTC' });
    await controller.test(user);
    for (const fn of [
      service.listSubscriptions,
      service.getPreferences,
      service.sendTest,
    ]) {
      expect(fn).toHaveBeenCalledWith('u1');
    }
    expect(service.updatePreferences).toHaveBeenCalledWith('u1', {
      timezone: 'UTC',
    });
  });

  it('broadcast passes the admin id, tip count and idempotency token', async () => {
    const { controller, service } = build();
    await controller.broadcast({ id: 'admin-1' } as any, {
      count: 3,
      dedupeToken: 'tok',
    });
    expect(service.broadcastNewVipTips).toHaveBeenCalledWith(
      'admin-1',
      3,
      'tok',
    );
    await controller.broadcast({ id: 'admin-1' } as any, {});
    expect(service.broadcastNewVipTips).toHaveBeenLastCalledWith(
      'admin-1',
      null,
      undefined,
    );
  });
});
