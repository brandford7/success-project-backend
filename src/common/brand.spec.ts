import {
  INTERNATIONAL_HELP_URL,
  RESPONSIBLE_GAMBLING_NOTE,
  responsibleGamblingFooterHtml,
} from './brand';

describe('responsible-gambling email note', () => {
  it('points to an international free service, not a UK-only one', () => {
    expect(RESPONSIBLE_GAMBLING_NOTE).toContain('18+');
    expect(RESPONSIBLE_GAMBLING_NOTE).toContain('gamblingtherapy.org');
    expect(RESPONSIBLE_GAMBLING_NOTE).not.toMatch(/begambleaware/i);
    expect(INTERNATIONAL_HELP_URL).toBe('https://www.gamblingtherapy.org');
  });

  it('links Gambling Therapy and the site help page in the HTML footer', () => {
    const html = responsibleGamblingFooterHtml('https://example.com/');
    expect(html).toContain('href="https://www.gamblingtherapy.org"');
    expect(html).toContain('href="https://example.com/responsible-gambling"');
  });

  it('leaves out the site link when the frontend URL is missing or unsafe', () => {
    for (const url of [
      undefined,
      null,
      '',
      'javascript:alert(1)',
      'https://x.com/"><script>',
    ]) {
      const html = responsibleGamblingFooterHtml(url);
      expect(html).toContain('gamblingtherapy.org');
      expect(html).not.toContain('/responsible-gambling');
    }
  });
});
