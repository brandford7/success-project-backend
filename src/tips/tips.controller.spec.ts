import 'reflect-metadata';
import { TipsController } from './tips.controller';
import { ROLES_KEY } from '../common/decorators/roles.decorator';
import { IS_PUBLIC_KEY } from '../common/decorators/public.decorator';

describe('TipsController authorization posture', () => {
  const proto: any = TipsController.prototype;

  it.each(['create', 'update', 'updateStatus', 'delete'])(
    '%s is admin-only and not public',
    (handler) => {
      expect(Reflect.getMetadata(ROLES_KEY, proto[handler])).toEqual(['admin']);
      expect(
        Reflect.getMetadata(IS_PUBLIC_KEY, proto[handler]),
      ).toBeUndefined();
    },
  );

  it.each(['findAll', 'findOne', 'getStatistics'])(
    '%s is public (entitlement is enforced inside the service)',
    (handler) => {
      expect(Reflect.getMetadata(IS_PUBLIC_KEY, proto[handler])).toBe(true);
    },
  );

  it('passes the caller through to findOne so premium tips can be gated', async () => {
    const service: any = { findById: jest.fn().mockResolvedValue({}) };
    const caller = { id: 'u1' } as any;
    await new TipsController(service).findOne('abc', caller);
    expect(service.findById).toHaveBeenCalledWith('abc', caller);
  });
});
