import type { QueryRunner } from 'typeorm';
import { legacyPhoneToE164 } from '../common/phone';
import { PhoneE1641796000000000 } from './migrations/1796000000000-PhoneE164';

describe('legacyPhoneToE164', () => {
  it.each([
    ['0241234567', '+233241234567'],
    ['024 123 4567', '+233241234567'],
    ['233241234567', '+233241234567'],
    ['+233241234567', '+233241234567'],
    ['+233 24 123 4567', '+233241234567'],
    ['0551234567', '+233551234567'],
    ['08031234567', '+2348031234567'],
    ['2348031234567', '+2348031234567'],
    ['+2348031234567', '+2348031234567'],
    ['+919876543210', '+919876543210'],
  ])('%s -> %s', (raw, expected) => {
    expect(legacyPhoneToE164(raw)).toBe(expected);
  });

  it.each([
    '0141234567', // Ghana local must start 2-5
    '024123456', // too short
    '0803123456', // Nigeria local is 11 digits
    '9876543210',
    'abc',
    '',
  ])('leaves %s unconverted', (raw) => {
    expect(legacyPhoneToE164(raw)).toBeNull();
  });

  it('returns null for non-strings', () => {
    expect(legacyPhoneToE164(undefined)).toBeNull();
    expect(legacyPhoneToE164(241234567)).toBeNull();
  });
});

describe('PhoneE164 migration', () => {
  function runner(rows: Array<{ id: string; phoneNumber: string }>) {
    const calls: Array<{ sql: string; params?: unknown[] }> = [];
    const q = {
      query: jest.fn((sql: string, params?: unknown[]) => {
        calls.push({ sql, params });
        return Promise.resolve(sql.startsWith('SELECT') ? rows : []);
      }),
    } as unknown as QueryRunner;
    const updates = () =>
      calls
        .filter((c) => c.sql.startsWith('UPDATE users SET'))
        .map((c) => c.params);
    const backups = () =>
      calls
        .filter((c) =>
          c.sql.startsWith('INSERT INTO "phone_e164_backup_users"'),
        )
        .map((c) => c.params);
    return { q, updates, backups };
  }

  beforeEach(() => jest.spyOn(console, 'log').mockImplementation(() => {}));
  afterEach(() => jest.restoreAllMocks());

  it('converts old formats, backs up originals, skips E.164 and unknown rows', async () => {
    const { q, updates, backups } = runner([
      { id: 'a', phoneNumber: '0241234567' },
      { id: 'b', phoneNumber: '2348031234567' },
      { id: 'c', phoneNumber: '+919876543210' },
      { id: 'd', phoneNumber: 'not-a-number' },
    ]);
    await new PhoneE1641796000000000().up(q);
    expect(updates()).toEqual([
      ['+233241234567', 'a'],
      ['+2348031234567', 'b'],
    ]);
    expect(backups()).toEqual([
      ['a', '0241234567'],
      ['b', '2348031234567'],
    ]);
  });

  it('leaves both rows alone when the converted number belongs to another account', async () => {
    const { q, updates } = runner([
      { id: 'old', phoneNumber: '0241234567' },
      { id: 'new', phoneNumber: '+233241234567' },
    ]);
    await new PhoneE1641796000000000().up(q);
    expect(updates()).toEqual([]);
    const logged = (console.log as jest.Mock).mock.calls.flat().join('\n');
    expect(logged).toContain('user old (same number as new)');
    expect(logged).not.toContain('0241234567');
  });

  it('converts only the first of two old rows that map to the same number', async () => {
    const { q, updates } = runner([
      { id: 'x', phoneNumber: '0241234567' },
      { id: 'y', phoneNumber: '233241234567' },
    ]);
    await new PhoneE1641796000000000().up(q);
    expect(updates()).toEqual([['+233241234567', 'x']]);
  });

  it('down restores from the backup table', async () => {
    const { q } = runner([]);
    await new PhoneE1641796000000000().down(q);
    const sqls = (q.query as jest.Mock).mock.calls.map((c) => c[0] as string);
    expect(sqls[0]).toContain('FROM "phone_e164_backup_users"');
    expect(sqls[1]).toContain('DROP TABLE');
  });
});
