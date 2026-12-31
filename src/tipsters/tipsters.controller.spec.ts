import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { TipstersController } from './tipsters.controller';
import { AdminTipstersController } from './admin-tipsters.controller';
import {
  ApplyTipsterDto,
  ListTipstersQueryDto,
  ReasonDto,
  TipsterTipDto,
} from './tipsters.dto';

const errors = (cls: new () => object, body: object) =>
  validateSync(plainToInstance(cls, body)).map((e) => e.property);

describe('TipstersController', () => {
  const svc: any = {
    listPublic: jest.fn().mockResolvedValue({ data: [] }),
    getPublic: jest.fn().mockResolvedValue({}),
    postTip: jest.fn().mockResolvedValue({}),
    listMyTips: jest.fn().mockResolvedValue({}),
  };
  const ctrl = new TipstersController(svc);
  const u: any = { id: 'u1' };

  it('list defaults to win rate, page 1, 20 per page', async () => {
    await ctrl.list({});
    expect(svc.listPublic).toHaveBeenCalledWith('winRate', 1, 20);
    await ctrl.list({ sort: 'profit', page: 2, limit: 10 });
    expect(svc.listPublic).toHaveBeenLastCalledWith('profit', 2, 10);
  });

  it('profile and own routes pass the caller through', async () => {
    await ctrl.profile('kofi', {});
    expect(svc.getPublic).toHaveBeenCalledWith('kofi', 1, 20);
    await ctrl.myTips(u, { page: 3 });
    expect(svc.listMyTips).toHaveBeenCalledWith(u, 3, 20);
  });
});

describe('AdminTipstersController', () => {
  it('passes the acting admin and the reason', async () => {
    const svc: any = {
      reject: jest.fn(),
      suspend: jest.fn(),
      approve: jest.fn(),
    };
    const ctrl = new AdminTipstersController(svc);
    const admin: any = { id: 'a1' };
    await ctrl.reject(admin, 'id1', { reason: 'Bio promises results' });
    expect(svc.reject).toHaveBeenCalledWith(
      admin,
      'id1',
      'Bio promises results',
    );
    await ctrl.approve(admin, 'id1');
    expect(svc.approve).toHaveBeenCalledWith(admin, 'id1');
  });
});

describe('tipster DTOs', () => {
  it('apply: handle is lower-cased and must be a slug', () => {
    const dto = plainToInstance(ApplyTipsterDto, {
      handle: ' Kofi_Tips ',
      displayName: 'Kofi',
    });
    expect(dto.handle).toBe('kofi_tips');
    expect(validateSync(dto)).toHaveLength(0);
    expect(
      errors(ApplyTipsterDto, { handle: 'ko', displayName: 'Kofi' }),
    ).toContain('handle');
    expect(
      errors(ApplyTipsterDto, { handle: 'kofi tips', displayName: 'Kofi' }),
    ).toContain('handle');
    expect(
      errors(ApplyTipsterDto, { handle: 'kofi', displayName: 'K' }),
    ).toContain('displayName');
    expect(
      errors(ApplyTipsterDto, {
        handle: 'kofi',
        displayName: 'Kofi',
        bio: 'x'.repeat(401),
      }),
    ).toContain('bio');
    expect(
      errors(ApplyTipsterDto, {
        handle: 'kofi',
        displayName: 'Kofi',
        leagues: Array(11).fill('L'),
      }),
    ).toContain('leagues');
  });

  it('tip: odds 1.10-20.00, reasoning up to 1000', () => {
    const base = {
      match: 'A vs B',
      league: 'L',
      kickoffTime: '2027-03-10T15:00:00Z',
      category: 'Full Time',
      pick: 'Draw',
      odds: 2,
    };
    expect(errors(TipsterTipDto, base)).toEqual([]);
    expect(errors(TipsterTipDto, { ...base, odds: 1.09 })).toContain('odds');
    expect(errors(TipsterTipDto, { ...base, odds: '20.01' })).toContain('odds');
    expect(
      errors(TipsterTipDto, { ...base, reasoning: 'x'.repeat(1001) }),
    ).toContain('reasoning');
    expect(errors(TipsterTipDto, { ...base, kickoffTime: 'soon' })).toContain(
      'kickoffTime',
    );
  });

  it('reason is required for reject and suspend', () => {
    expect(errors(ReasonDto, {})).toContain('reason');
    expect(errors(ReasonDto, { reason: '  ' })).toContain('reason');
    expect(errors(ReasonDto, { reason: 'Promises results' })).toEqual([]);
  });

  it('list sort is one of profit, winRate, tips', () => {
    expect(errors(ListTipstersQueryDto, { sort: 'roi' })).toContain('sort');
    expect(
      errors(ListTipstersQueryDto, { sort: 'tips', limit: '51' }),
    ).toContain('limit');
  });
});
