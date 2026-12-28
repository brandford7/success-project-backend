import {
  ExceptionFilter,
  Catch,
  ArgumentsHost,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { Request, Response } from 'express';
import { QueryFailedError } from 'typeorm';
import { RateLimitedException } from '../keyed-rate-limiter';

interface ErrorResponse {
  statusCode: number;
  timestamp: string;
  path: string;
  method: string;
  message: string | string[];
  error?: string;
  /** Present only when NODE_ENV=development. */
  details?: { name: string };
  /** Locked VIP tip (403): public match details only, never the pick. */
  teaser?: Record<string, unknown>;
}

interface ClientHttpError {
  status?: number;
  statusCode?: number;
}

/** An error object (not a Nest HttpException) that carries a 4xx HTTP status. */
function isClientHttpError(e: unknown): e is ClientHttpError {
  if (!(e instanceof Error)) return false;
  const { status, statusCode } = e as ClientHttpError;
  const code = status ?? statusCode;
  return typeof code === 'number' && code >= 400 && code < 500;
}

/** Seconds a client should wait before retrying a shed (503) request. */
export const POOL_RETRY_AFTER_SECONDS = 2;

/**
 * Database connection pool exhausted or Postgres out of connection slots:
 * pg-pool's acquire timeout ("timeout exceeded when trying to connect"), the
 * driver's connection timeout, or SQLSTATE 53300 (too_many_connections) /
 * 57P03 (cannot_connect_now). This is overload, not a bug: the right answer is
 * 503 + Retry-After, never a 500 that pages someone or leaks driver text.
 */
function isPoolExhausted(e: unknown): boolean {
  if (!(e instanceof Error)) return false;
  const err = e as Error & { code?: string; driverError?: { code?: string } };
  const code = err.code ?? err.driverError?.code;
  if (code === '53300' || code === '57P03') return true;
  return /timeout exceeded when trying to connect|Connection terminated due to connection timeout/i.test(
    err.message,
  );
}

/** Strips the query string: it can carry tokens or PII and must not be logged/echoed. */
function pathOnly(url: string): string {
  const i = url.indexOf('?');
  return i === -1 ? url : url.slice(0, i);
}

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger(AllExceptionsFilter.name);

  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();

    let statusCode: number = HttpStatus.INTERNAL_SERVER_ERROR;
    // Default for ANYTHING not explicitly recognised: a generic message. The
    // previous version returned `exception.message` for unknown errors, which
    // leaks internals (driver messages, file paths, library errors).
    let message: string | string[] = 'Internal server error';
    let error = 'Internal Server Error';
    let teaser: Record<string, unknown> | undefined;

    if (exception instanceof HttpException) {
      statusCode = exception.getStatus();
      const body = exception.getResponse();
      if (typeof body === 'string') {
        message = body;
        error = exception.name;
      } else if (body && typeof body === 'object') {
        const obj = body as {
          message?: string | string[];
          error?: string;
          teaser?: unknown;
        };
        message = obj.message ?? message;
        error = obj.error ?? exception.name;
        // Only a 403 may carry a teaser (a locked VIP tip's public details).
        if (
          statusCode === 403 &&
          obj.teaser &&
          typeof obj.teaser === 'object'
        ) {
          teaser = obj.teaser as Record<string, unknown>;
        }
      }
      // Body-parser JSON failures arrive as a BadRequestException whose
      // message is V8's JSON.parse text, which on current Node can QUOTE the
      // submitted body (e.g. `Unexpected token 'h', "hunter2" is not valid
      // JSON`). Never echo that: auth routes carry passwords.
      if (typeof message === 'string' && /\bJSON\b/.test(message)) {
        message = 'Malformed JSON body';
      }
      // 5xx HttpExceptions raised deliberately can carry internals too.
      if (statusCode >= 500) {
        message = 'Internal server error';
      }
    } else if (isPoolExhausted(exception)) {
      statusCode = HttpStatus.SERVICE_UNAVAILABLE;
      message = 'Service temporarily busy, please retry shortly';
      error = 'Service Unavailable';
      response.setHeader('Retry-After', String(POOL_RETRY_AFTER_SECONDS));
    } else if (exception instanceof QueryFailedError) {
      // Never echo SQL, parameters or constraint names to the client.
      const code = (exception as unknown as { code?: string }).code;
      if (code === '23505') {
        statusCode = HttpStatus.CONFLICT;
        message = 'A record with this value already exists';
        error = 'Conflict';
      } else if (code === '23503') {
        statusCode = HttpStatus.CONFLICT;
        message = 'Operation conflicts with related data';
        error = 'Conflict';
      } else if (code === '40001' || code === '40P01') {
        // Serialization failure / deadlock (e.g. two concurrent refreshes with
        // the same token): transient, safe for the client to retry.
        statusCode = HttpStatus.CONFLICT;
        message = 'Concurrent request conflict, please retry';
        error = 'Conflict';
      } else if (code === '23502' || code === '22P02') {
        statusCode = HttpStatus.BAD_REQUEST;
        message = 'Invalid request data';
        error = 'Bad Request';
      } else {
        error = 'Internal Server Error';
      }
    } else if (isClientHttpError(exception)) {
      // body-parser / http-errors style errors raised by middleware before a
      // route runs (oversized body -> 413, malformed JSON -> 400). They carry
      // their own 4xx status; without this they fell through to a generic 500.
      // The library message is NOT echoed (it can quote request content).
      statusCode = exception.status ?? exception.statusCode ?? 400;
      error = statusCode === 413 ? 'Payload Too Large' : 'Bad Request';
      message =
        statusCode === 413
          ? 'Request body too large'
          : statusCode === 415
            ? 'Unsupported content type'
            : 'Malformed request';
    }

    if (statusCode === 429) {
      // Every 429 must carry an accurate standard Retry-After. The throttler
      // library only sets `Retry-After` for its unnamed tier; the `short` and
      // `long` tiers set `Retry-After-short` / `Retry-After-long`, which no
      // client understands. Promote the longest wait to the standard header.
      const own =
        exception instanceof RateLimitedException
          ? exception.retryAfterSeconds
          : undefined;
      const present = Number(response.getHeader?.('Retry-After'));
      let wait: number;
      if (own !== undefined) {
        wait = own;
      } else if (Number.isFinite(present) && present > 0) {
        wait = present;
      } else {
        const waits = ['Retry-After-short', 'Retry-After-long']
          .map((h) => Number(response.getHeader?.(h)))
          .filter((n) => Number.isFinite(n) && n > 0);
        wait = waits.length ? Math.max(...waits) : 60;
      }
      response.setHeader('Retry-After', String(wait));
      // Human message instead of "ThrottlerException: Too Many Requests".
      message = `Too many requests. Please wait ${wait} second${wait === 1 ? '' : 's'} and try again.`;
      error = 'Too Many Requests';
    }

    const path = pathOnly(request.originalUrl ?? request.url);
    const summary = `[${request.method}] ${path} -> ${statusCode}`;

    if (statusCode === 503 && !(exception instanceof HttpException)) {
      // Overload shedding can fire hundreds of times a second: one-line warn,
      // no stack, so the log stays readable and cheap.
      this.logger.warn(`${summary} database pool exhausted; shed with 503`);
    } else if (statusCode >= 500) {
      // Full detail stays server-side only.
      this.logger.error(
        summary,
        exception instanceof Error ? exception.stack : String(exception),
      );
    } else {
      this.logger.warn(
        `${summary} ${typeof message === 'string' ? message : message.join('; ')}`,
      );
    }

    const body: ErrorResponse = {
      statusCode,
      timestamp: new Date().toISOString(),
      path,
      method: request.method,
      message,
      error,
    };
    if (teaser) body.teaser = teaser;
    if (process.env.NODE_ENV === 'development' && exception instanceof Error) {
      body.details = { name: exception.name };
    }

    response.status(statusCode).json(body);
  }
}
