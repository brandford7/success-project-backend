import { AppConfigService } from './app-config.service';

function cfg(env: Record<string, string | undefined>) {
  const config: any = { get: (k: string) => env[k] };
  return new AppConfigService(config).email.logoUrl;
}

describe('email logo URL', () => {
  it('defaults to the site icon on the https frontend', () => {
    expect(cfg({ FRONTEND_URL: 'https://successsecretbet.com/' })).toBe(
      'https://successsecretbet.com/android-chrome-192x192.png',
    );
  });
  it('uses EMAIL_LOGO_URL when set', () => {
    expect(
      cfg({
        FRONTEND_URL: 'https://a.com',
        EMAIL_LOGO_URL: ' https://cdn.b.com/logo.png ',
      }),
    ).toBe('https://cdn.b.com/logo.png');
  });
  it('is left out for local or non-https addresses, which email apps cannot load', () => {
    expect(cfg({ FRONTEND_URL: 'http://localhost:3000' })).toBeUndefined();
    expect(cfg({ FRONTEND_URL: 'https://localhost:3000' })).toBeUndefined();
    expect(cfg({ EMAIL_LOGO_URL: 'http://a.com/logo.png' })).toBeUndefined();
    expect(cfg({})).toBeUndefined();
  });
});
