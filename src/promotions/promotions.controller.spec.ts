import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { ThrottlerException } from '@nestjs/throttler';
import {
  GoController,
  GoThrottleRedirectFilter,
} from './promotions.controller';
import { CreatePartnerDto, RecordViewsDto } from './promotions.dto';

function res() {
  const headers: Record<string, string> = {};
  return {
    headers,
    setHeader: jest.fn((k: string, v: string) => (headers[k] = v)),
    removeHeader: jest.fn((k: string) => delete headers[k]),
    redirect: jest.fn(),
  };
}

describe('GoController', () => {
  const config: any = {
    ssrProxySecret: undefined,
    trustCfIpCountry: true,
    frontendUrl: 'https://site.example/',
  };

  it('302s to the URL the service resolved from the database', async () => {
    const svc: any = {
      resolveClick: jest.fn().mockResolvedValue('https://aff.example.com/x'),
    };
    const r = res();
    const req: any = { headers: { 'cf-ipcountry': 'GH' }, ip: '41.66.1.2' };
    await new GoController(svc, config).go(
      '1xbet',
      'tip_line',
      undefined,
      req,
      r as any,
    );
    expect(r.redirect).toHaveBeenCalledWith(302, 'https://aff.example.com/x');
    expect(svc.resolveClick.mock.calls[0][1]).toMatchObject({
      ip: '41.66.1.2',
      country: 'GH',
    });
    expect(r.headers['Cache-Control']).toBe('no-store');
    expect(r.headers['X-Robots-Tag']).toBe('noindex, nofollow');
    expect(r.removeHeader).toHaveBeenCalledWith('Set-Cookie');
  });

  it('without TRUST_CF_IPCOUNTRY a CF-IPCountry header is ignored', async () => {
    const svc: any = { resolveClick: jest.fn().mockResolvedValue(null) };
    await new GoController(svc, { ...config, trustCfIpCountry: false }).go(
      '1xbet',
      'home',
      undefined,
      { headers: { 'cf-ipcountry': 'GH' }, ip: '41.66.1.2' } as any,
      res() as any,
    );
    expect(svc.resolveClick.mock.calls[0][1].country).toBeNull();
  });

  it('through the Nuxt server (valid X-SSR-Auth): uses the forwarded visitor IP and country', async () => {
    const SECRET = 'n'.repeat(40);
    const svc: any = {
      resolveClick: jest.fn().mockResolvedValue('https://aff.example.com/x'),
    };
    const r = res();
    await new GoController(svc, {
      ...config,
      ssrProxySecret: SECRET,
      trustCfIpCountry: false,
    }).go(
      '1xbet',
      'tip_line',
      undefined,
      {
        headers: {
          'x-ssr-auth': SECRET,
          'x-ssr-client-ip': '41.66.9.9',
          'x-ssr-client-country': 'GH',
        },
        ip: '10.0.0.5', // the Nuxt server
      } as any,
      r as any,
    );
    expect(svc.resolveClick.mock.calls[0][1]).toMatchObject({
      ip: '41.66.9.9',
      country: 'GH',
    });
    expect(r.redirect).toHaveBeenCalledWith(302, 'https://aff.example.com/x');
  });

  it('a throttled /go redirects to the bookmakers page instead of a JSON 429', () => {
    const r = res();
    const host: any = { switchToHttp: () => ({ getResponse: () => r }) };
    new GoThrottleRedirectFilter(config).catch(new ThrottlerException(), host);
    expect(r.redirect).toHaveBeenCalledWith(
      302,
      'https://site.example/bookmakers',
    );
    expect(r.headers['Cache-Control']).toBe('no-store');
  });

  it('GoController is wired to the throttle redirect filter', () => {
    const filters = Reflect.getMetadata('__exceptionFilters__', GoController);
    expect(filters).toContain(GoThrottleRedirectFilter);
  });

  it('falls back to the site bookmakers page, never to a query value', async () => {
    const svc: any = { resolveClick: jest.fn().mockResolvedValue(null) };
    const r = res();
    await new GoController(svc, config).go(
      'nope',
      'https://evil.example',
      'https://evil.example',
      { headers: {}, ip: '1.2.3.4' } as any,
      r as any,
    );
    expect(r.redirect).toHaveBeenCalledWith(
      302,
      'https://site.example/bookmakers',
    );
  });
});

describe('DTO validation', () => {
  const errs = (cls: any, body: unknown) =>
    validateSync(plainToInstance<object, unknown>(cls, body), {
      whitelist: true,
      forbidNonWhitelisted: true,
    });

  it('CreatePartnerDto rejects non-https and script URLs', () => {
    for (const affiliateUrl of [
      'javascript:alert(1)',
      'data:text/html,x',
      'http://a.example.com',
    ]) {
      expect(
        errs(CreatePartnerDto, { name: 'X', affiliateUrl }),
      ).not.toHaveLength(0);
    }
    expect(
      errs(CreatePartnerDto, {
        name: 'X',
        affiliateUrl: 'https://a.example.com/?r=1',
        countries: ['gh', 'NG'],
        placements: ['tip_line', 'home'],
      }),
    ).toHaveLength(0);
  });

  it('CreatePartnerDto rejects bad placements, countries and slugs', () => {
    const base = { name: 'X', affiliateUrl: 'https://a.example.com' };
    expect(
      errs(CreatePartnerDto, { ...base, placements: ['sidebar'] }),
    ).not.toHaveLength(0);
    expect(
      errs(CreatePartnerDto, { ...base, countries: ['GHA'] }),
    ).not.toHaveLength(0);
    expect(
      errs(CreatePartnerDto, { ...base, slug: 'Bad Slug' }),
    ).not.toHaveLength(0);
  });

  it('RecordViewsDto caps the batch at 20', () => {
    const item = {
      partnerId: '11111111-1111-4111-8111-111111111111',
      placement: 'home',
    };
    expect(errs(RecordViewsDto, { items: [item] })).toHaveLength(0);
    expect(
      errs(RecordViewsDto, { items: Array(21).fill(item) }),
    ).not.toHaveLength(0);
    expect(errs(RecordViewsDto, { items: [] })).not.toHaveLength(0);
  });
});
