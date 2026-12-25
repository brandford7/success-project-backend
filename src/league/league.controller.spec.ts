import 'reflect-metadata';
import { LeaguesController } from './league.controller';
import { IS_PUBLIC_KEY } from '../common/decorators/public.decorator';

describe('LeaguesController', () => {
  const service: any = {
    searchLeagues: jest.fn().mockResolvedValue([{ name: 'x' }]),
    findAll: jest.fn(),
    getPopularLeagues: jest.fn(),
    findByCountry: jest.fn(),
  };
  const controller = new LeaguesController(service);

  it('returns nothing (and does not query) for a too-short search', async () => {
    expect(await controller.search({ q: 'a' })).toEqual([]);
    expect(await controller.search({})).toEqual([]);
    expect(service.searchLeagues).not.toHaveBeenCalled();
  });

  it('delegates a valid search', async () => {
    await controller.search({ q: 'prem' });
    expect(service.searchLeagues).toHaveBeenCalledWith('prem');
  });

  it('keeps the read-only catalogue endpoints explicitly public', () => {
    for (const handler of ['findAll', 'search', 'popular', 'byCountry']) {
      const fn = (LeaguesController.prototype as any)[handler];
      expect(Reflect.getMetadata(IS_PUBLIC_KEY, fn)).toBe(true);
    }
  });
});
