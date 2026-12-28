import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { RegisterDto } from '../auth/dto/register.dto';
import { CreateUserDto } from '../users/dto/create-user.dto';
import { User } from '../users/entities/user.entity';
import {
  E164,
  PHONE_FORMAT_MESSAGE,
  normalizePhone,
  phoneLookupCandidates,
} from './phone';

const PASSWORD = 'Str0ngPass!';

async function register(phoneNumber: unknown) {
  const dto = plainToInstance(RegisterDto, { phoneNumber, password: PASSWORD });
  const errors = await validate(dto);
  return { dto, errors: errors.filter((e) => e.property === 'phoneNumber') };
}

describe('international phone numbers', () => {
  describe('normalizePhone', () => {
    it.each([
      ['+233 24 123 4567', '+233241234567'], // Ghana
      ['+234 803 123 4567', '+2348031234567'], // Nigeria
      ['+91 98765 43210', '+919876543210'], // India
      ['+92 300 1234567', '+923001234567'], // Pakistan
      ['+880 1712-345678', '+8801712345678'], // Bangladesh
      ['+254 712 345 678', '+254712345678'], // Kenya
      ['+256 772 123456', '+256772123456'], // Uganda
      ['+255 754 123 456', '+255754123456'], // Tanzania
      ['+44 (0)20 7946 0018', '+442079460018'], // UK with trunk (0)
      ['0091 98765 43210', '+919876543210'], // 00 dialling prefix
      ['+1 (415) 555-0132', '+14155550132'],
      ['+49.30.1234567', '+49301234567'],
    ])('%s -> %s', (raw, e164) => {
      expect(normalizePhone(raw)).toBe(e164);
      expect(E164.test(e164)).toBe(true);
    });

    it.each([
      '024 123 4567', // local number: no country code, ambiguous
      '233241234567', // no + or 00
      '+0 123 456 789', // country code cannot start with 0
      '+12345', // too short
      '+1234567890123456', // 16 digits, over the E.164 maximum
      '+233 24x 123 4567',
      '',
      '   ',
    ])('rejects %j', (raw) => {
      expect(normalizePhone(raw)).toBeNull();
    });

    it('rejects non-strings', () => {
      expect(normalizePhone(233241234567)).toBeNull();
      expect(normalizePhone(null)).toBeNull();
    });
  });

  describe('RegisterDto', () => {
    it.each([
      ['+91 98765 43210', '+919876543210'],
      ['+254712345678', '+254712345678'],
      ['+880 1712 345678', '+8801712345678'],
      ['+233 24 123 4567', '+233241234567'],
      ['+234 803 123 4567', '+2348031234567'],
      ['+44 7700 900123', '+447700900123'],
    ])('accepts %s and stores it as %s', async (raw, e164) => {
      const { dto, errors } = await register(raw);
      expect(errors).toHaveLength(0);
      expect(dto.phoneNumber).toBe(e164);
    });

    it('no longer limits sign-up to Ghana and Nigeria', async () => {
      const { errors } = await register('+923001234567');
      expect(errors).toHaveLength(0);
    });

    it('rejects a number without a country code with clear guidance', async () => {
      const { errors } = await register('0241234567');
      expect(errors).toHaveLength(1);
      expect(Object.values(errors[0].constraints ?? {})).toContain(
        PHONE_FORMAT_MESSAGE,
      );
    });

    it('rejects a non-string phone number with a 400, not a crash', async () => {
      const { errors } = await register(12345678);
      expect(errors.length).toBeGreaterThan(0);
    });
  });

  describe('CreateUserDto', () => {
    it('normalises to E.164 the same way', async () => {
      const dto = plainToInstance(CreateUserDto, {
        phoneNumber: '0091 98765 43210',
        password: PASSWORD,
      });
      const errors = (await validate(dto)).filter(
        (e) => e.property === 'phoneNumber',
      );
      expect(errors).toHaveLength(0);
      expect(dto.phoneNumber).toBe('+919876543210');
    });
  });

  describe('uniqueness across spellings', () => {
    it('different spellings of one number normalise to one stored value', () => {
      const spellings = [
        '+91 98765 43210',
        '+91-98765-43210',
        '0091 9876543210',
        '+919876543210',
      ];
      expect(new Set(spellings.map((s) => normalizePhone(s))).size).toBe(1);
    });

    it('lookup candidates try the canonical form, then the raw input for older rows', () => {
      expect(phoneLookupCandidates(' +233 24 123 4567 ')).toEqual([
        '+233241234567',
        '+233 24 123 4567',
      ]);
      expect(phoneLookupCandidates('+233241234567')).toEqual(['+233241234567']);
      expect(phoneLookupCandidates('0241234567')).toEqual([
        '+233241234567',
        '0241234567',
      ]);
      expect(phoneLookupCandidates('+447700900123')).toEqual(['+447700900123']);
      expect(phoneLookupCandidates('')).toEqual([]);
      expect(phoneLookupCandidates(undefined)).toEqual([]);
    });

    it('User.normalizePhoneNumber returns E.164 for valid international input', () => {
      expect(User.normalizePhoneNumber('+254 712 345 678')).toBe(
        '+254712345678',
      );
    });
  });
});
