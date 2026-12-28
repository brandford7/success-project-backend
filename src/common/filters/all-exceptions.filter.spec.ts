import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common';
import { QueryFailedError } from 'typeorm';
import { AllExceptionsFilter } from './all-exceptions.filter';
import { RateLimitedException } from '../keyed-rate-limiter';

function run(exception: unknown, url = '/api/x?token=SECRET') {
  const json = jest.fn();
  const status = jest.fn().mockReturnValue({ json });
  const setHeader = jest.fn();
  const host: any = {
    switchToHttp: () => ({
      getResponse: () => ({ status, setHeader }),
      getRequest: () => ({ method: 'GET', url, originalUrl: url }),
    }),
  };
  new AllExceptionsFilter().catch(exception, host);
  return {
    status: status.mock.calls[0][0] as number,
    body: json.mock.calls[0][0],
    headers: Object.fromEntries(setHeader.mock.calls as [string, string][]),
  };
}

describe('AllExceptionsFilter (no information leakage)', () => {
  const original = process.env.NODE_ENV;
  afterEach(() => {
    process.env.NODE_ENV = original;
  });

  it.each([
    [
      'pg-pool acquire timeout',
      new Error('timeout exceeded when trying to connect'),
    ],
    [
      'driver connection timeout',
      new Error('Connection terminated due to connection timeout'),
    ],
    [
      'too_many_connections (SQLSTATE 53300)',
      Object.assign(new Error('sorry, too many clients already'), {
        code: '53300',
      }),
    ],
  ])('maps %s to 503 + Retry-After without leaking text', (_n, err) => {
    process.env.NODE_ENV = 'production';
    const { status, body, headers } = run(err);
    expect(status).toBe(503);
    expect(headers['Retry-After']).toBe('2');
    expect(body.message).toBe('Service temporarily busy, please retry shortly');
    expect(JSON.stringify(body)).not.toMatch(
      /pg-pool|too many clients|timeout exceeded/i,
    );
  });

  it('returns a generic 500 for unknown errors instead of the internal message', () => {
    process.env.NODE_ENV = 'production';
    const { status, body } = run(
      new Error('connect ECONNREFUSED 10.0.0.5:5432 password=hunter2'),
    );
    expect(status).toBe(500);
    expect(body.message).toBe('Internal server error');
    expect(JSON.stringify(body)).not.toMatch(
      /ECONNREFUSED|hunter2|10\.0\.0\.5/,
    );
    expect(body.details).toBeUndefined();
  });

  it('never returns SQL, parameters or constraint names for database errors', () => {
    const err = new QueryFailedError(
      'INSERT INTO users (email) VALUES ($1)',
      ['victim@example.com'],
      Object.assign(
        new Error(
          'duplicate key value violates unique constraint "UQ_97672ac88f789774dd47f7c8be3"',
        ),
        {
          code: '23505',
        },
      ),
    );
    const { status, body } = run(err);
    expect(status).toBe(409);
    const text = JSON.stringify(body);
    expect(text).not.toMatch(/INSERT|UQ_|victim@example|violates/);
    expect(body.message).toBe('A record with this value already exists');
  });

  it('maps unknown database failures to an opaque 500', () => {
    const err = new QueryFailedError(
      'SELECT secret FROM t',
      [],
      Object.assign(new Error('boom: relation "t" does not exist'), {
        code: '42P01',
      }),
    );
    const { status, body } = run(err);
    expect(status).toBe(500);
    expect(JSON.stringify(body)).not.toMatch(/relation|SELECT|boom/);
  });

  it('passes deliberate 4xx messages through unchanged', () => {
    const nf = run(new NotFoundException('Tip not found'));
    expect(nf.status).toBe(404);
    expect(nf.body.message).toBe('Tip not found');
    const bad = run(new BadRequestException(['page must not be less than 1']));
    expect(bad.body.message).toEqual(['page must not be less than 1']);
  });

  it('masks the message of deliberately-thrown 5xx HttpExceptions too', () => {
    const { status, body } = run(
      new InternalServerErrorException('stack: /srv/app/secret.ts:12'),
    );
    expect(status).toBe(500);
    expect(body.message).toBe('Internal server error');
  });

  it('passes a locked tip teaser through on a 403 only', () => {
    const teaser = { id: 't', match: 'A vs B' };
    const f = run(new ForbiddenException({ message: 'VIP', teaser }));
    expect(f.status).toBe(403);
    expect(f.body.message).toBe('VIP');
    expect(f.body.teaser).toEqual(teaser);
    const nf = run(new NotFoundException({ message: 'x', teaser }));
    expect(nf.body.teaser).toBeUndefined();
    expect(run(new ForbiddenException('no')).body.teaser).toBeUndefined();
  });

  it('keeps the HTTP status of non-Nest HttpExceptions', () => {
    expect(run(new HttpException('teapot', 418)).status).toBe(418);
  });

  it('strips the query string from the echoed path (it can carry tokens)', () => {
    const { body } = run(
      new NotFoundException('x'),
      '/api/x?token=SECRET&email=a@b.co',
    );
    expect(body.path).toBe('/api/x');
    expect(JSON.stringify(body)).not.toContain('SECRET');
  });

  it('only includes debug details in development, and never a stack', () => {
    process.env.NODE_ENV = 'development';
    const { body } = run(new Error('oops'));
    expect(body.details).toEqual({ name: 'Error' });
    expect(JSON.stringify(body)).not.toMatch(/at .*\(.*:\d+:\d+\)/);
  });

  it('maps body-parser errors to their 4xx status instead of a generic 500', () => {
    const tooLarge = Object.assign(new Error('request entity too large'), {
      status: 413,
      statusCode: 413,
      type: 'entity.too.large',
    });
    const r1 = run(tooLarge);
    expect(r1.status).toBe(413);
    expect(r1.body.message).toBe('Request body too large');

    const badJson = Object.assign(
      new SyntaxError(
        'Unexpected token } in JSON at position 17: {"password":"hunter2"}',
      ),
      { status: 400, statusCode: 400, type: 'entity.parse.failed' },
    );
    const r2 = run(badJson);
    expect(r2.status).toBe(400);
    expect(r2.body.message).toBe('Malformed request');
    // the parser message can quote request content (passwords): never echoed
    expect(JSON.stringify(r2.body)).not.toContain('hunter2');
  });

  it('does not treat arbitrary errors with a 5xx-ish status as client errors', () => {
    const r = run(Object.assign(new Error('boom'), { status: 502 }));
    expect(r.status).toBe(500);
    expect(r.body.message).toBe('Internal server error');
  });

  it('never echoes request content quoted in a JSON parse error (e.g. a password)', () => {
    const r = run(
      new BadRequestException(
        `Unexpected token 'h', "hunter2" is not valid JSON`,
      ),
    );
    expect(r.status).toBe(400);
    expect(r.body.message).toBe('Malformed JSON body');
    expect(JSON.stringify(r.body)).not.toContain('hunter2');
  });
});

describe('AllExceptionsFilter 429 Retry-After', () => {
  function run429(exception: unknown, existing: Record<string, string> = {}) {
    const json = jest.fn();
    const status = jest.fn().mockReturnValue({ json });
    const headers: Record<string, string> = { ...existing };
    const host: any = {
      switchToHttp: () => ({
        getResponse: () => ({
          status,
          getHeader: (h: string) => headers[h],
          setHeader: (h: string, v: string) => (headers[h] = v),
        }),
        getRequest: () => ({ method: 'POST', url: '/x', originalUrl: '/x' }),
      }),
    };
    new AllExceptionsFilter().catch(exception, host);
    return { status: status.mock.calls[0][0] as number, headers };
  }

  it('uses the exact wait of a RateLimitedException', () => {
    const { status, headers } = run429(new RateLimitedException(37));
    expect(status).toBe(429);
    expect(headers['Retry-After']).toBe('37');
  });

  it('promotes the library short/long tier headers to the standard Retry-After', () => {
    const e = new HttpException('x', 429);
    expect(run429(e, { 'Retry-After-short': '8' }).headers['Retry-After']).toBe(
      '8',
    );
  });

  it('keeps the library Retry-After when it is already present', () => {
    const e = new HttpException('x', 429);
    expect(run429(e, { 'Retry-After': '41' }).headers['Retry-After']).toBe(
      '41',
    );
  });
});
