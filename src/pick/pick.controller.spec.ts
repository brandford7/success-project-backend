import 'reflect-metadata';
import { PicksController } from './pick.controller';
import { ROLES_KEY } from '../common/decorators/roles.decorator';
import { IS_PUBLIC_KEY } from '../common/decorators/public.decorator';

describe('PicksController authorization', () => {
  const proto: any = PicksController.prototype;

  it('requires the admin role for the mutating routes (they used to be open to anyone)', () => {
    expect(Reflect.getMetadata(ROLES_KEY, proto.seedPicks)).toEqual(['admin']);
    expect(Reflect.getMetadata(ROLES_KEY, proto.incrementUsage)).toEqual([
      'admin',
    ]);
    expect(Reflect.getMetadata(IS_PUBLIC_KEY, proto.seedPicks)).toBeUndefined();
    expect(
      Reflect.getMetadata(IS_PUBLIC_KEY, proto.incrementUsage),
    ).toBeUndefined();
  });

  it('keeps the read-only listings public', () => {
    expect(Reflect.getMetadata(IS_PUBLIC_KEY, proto.getAllPicks)).toBe(true);
    expect(Reflect.getMetadata(IS_PUBLIC_KEY, proto.getPopular)).toBe(true);
  });

  it('delegates popular picks with the validated limit', async () => {
    const service: any = { getPopularPicks: jest.fn().mockResolvedValue([]) };
    await new PicksController(service).getPopular({ limit: 7 });
    expect(service.getPopularPicks).toHaveBeenCalledWith(7);
  });
});
