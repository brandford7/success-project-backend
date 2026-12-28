import {
  NOWPAYMENTS_ALLOWED_BASE_URLS,
  normaliseNowPaymentsBaseUrl,
} from '../payments/gateways/nowpayments-hosts';
import { isAcceptableExtraSuffix } from '../notifications/endpoint-policy';
import { plainToInstance, Transform } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUrl,
  Max,
  Min,
  MinLength,
  ValidateIf,
  validateSync,
} from 'class-validator';

export enum NodeEnv {
  Development = 'development',
  Test = 'test',
  Production = 'production',
}

/**
 * Coerces the strings that always come out of `process.env` into booleans.
 * Anything other than an explicit truthy spelling is false, so a typo can
 * never accidentally enable a dangerous flag.
 */
const toBoolean = ({ value }: { value: unknown }): unknown => {
  if (typeof value === 'boolean') return value;
  if (value === undefined || value === null || value === '') return undefined;
  return (
    typeof value === 'string' &&
    ['true', '1', 'yes', 'on'].includes(value.toLowerCase())
  );
};

const toInt = ({ value }: { value: unknown }): unknown => {
  if (value === undefined || value === null || value === '') return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : value;
};

/**
 * The full environment contract for the API.
 *
 * Validation runs once, synchronously, during `ConfigModule.forRoot`, so a
 * misconfigured deployment fails at boot with a precise message instead of
 * failing later on a request path (or, worse, silently running insecurely —
 * e.g. an `undefined` JWT secret).
 */
export class EnvironmentVariables {
  @IsEnum(NodeEnv, {
    message: `NODE_ENV must be one of: ${Object.values(NodeEnv).join(', ')}`,
  })
  NODE_ENV: NodeEnv = NodeEnv.Development;

  @Transform(toInt)
  @IsInt()
  @Min(1)
  @Max(65535)
  PORT: number = 3001;

  // ---------------------------------------------------------------------------
  // Database. Either DB_URL on its own, or the discrete DB_* parts.
  // ---------------------------------------------------------------------------

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  DB_URL?: string;

  @ValidateIf((o: EnvironmentVariables) => !o.DB_URL)
  @IsString()
  @IsNotEmpty({ message: 'DB_HOST is required when DB_URL is not set' })
  DB_HOST?: string;

  @ValidateIf((o: EnvironmentVariables) => !o.DB_URL)
  @Transform(toInt)
  @IsInt()
  @Min(1)
  @Max(65535)
  DB_PORT: number = 5432;

  @ValidateIf((o: EnvironmentVariables) => !o.DB_URL)
  @IsString()
  @IsNotEmpty({ message: 'DB_USERNAME is required when DB_URL is not set' })
  DB_USERNAME?: string;

  @ValidateIf((o: EnvironmentVariables) => !o.DB_URL)
  @IsString()
  DB_PASSWORD?: string;

  @ValidateIf((o: EnvironmentVariables) => !o.DB_URL)
  @IsString()
  @IsNotEmpty({ message: 'DB_NAME is required when DB_URL is not set' })
  DB_NAME?: string;

  @Transform(toBoolean)
  @IsBoolean()
  DB_SSL: boolean = false;

  /**
   * Verify the database server certificate when DB_SSL=true. Defaults to
   * true (safe). Set false ONLY for a provider with a self-signed chain you
   * cannot pin; prefer DB_SSL_CA instead.
   */
  @Transform(toBoolean)
  @IsBoolean()
  DB_SSL_REJECT_UNAUTHORIZED: boolean = true;

  /** PEM CA certificate for the DB server (use 
 for newlines in .env). */
  @IsOptional()
  @IsString()
  DB_SSL_CA?: string;

  @Transform(toInt)
  @IsInt()
  @Min(1)
  @Max(200)
  DB_POOL_SIZE: number = 20;

  /**
   * How long a request may wait for a free pooled connection before it is
   * shed with HTTP 503 + Retry-After (pool exhausted). Fail fast: queuing
   * for 10 s only builds a backlog.
   */
  @Transform(toInt)
  @IsInt()
  @Min(500)
  @Max(60000)
  DB_CONNECTION_TIMEOUT_MS: number = 5000;

  /**
   * statement_timeout for the migration CLI / release job only (ms).
   * 0 = no timeout (default): long ALTER TYPE rewrites and index builds on
   * big tables must not be killed half-way.
   */
  @Transform(toInt)
  @IsInt()
  @Min(0)
  @Max(86_400_000)
  MIGRATION_STATEMENT_TIMEOUT_MS: number = 0;

  /** Postgres `statement_timeout`, in milliseconds. Caps runaway queries. */
  @Transform(toInt)
  @IsInt()
  @Min(1000)
  DB_STATEMENT_TIMEOUT_MS: number = 15000;

  /**
   * TypeORM schema auto-sync. Hard-gated: `validateEnvironment` rejects this
   * being true whenever NODE_ENV is production, because sync against a real
   * database silently drops columns. Migrations are the supported path.
   */
  @Transform(toBoolean)
  @IsBoolean()
  DB_SYNCHRONIZE: boolean = false;

  // ---------------------------------------------------------------------------
  // JWT (access tokens only; refresh tokens are opaque and DB-backed).
  // ---------------------------------------------------------------------------

  @IsString()
  @MinLength(32, { message: 'JWT_SECRET must be at least 32 characters' })
  JWT_SECRET!: string;

  // JWT_REFRESH_SECRET is intentionally NOT part of the schema any more:
  // refresh tokens are opaque random values stored hashed in the database, so
  // no signing secret exists for them. A leftover value in an old .env is
  // simply ignored.

  /** Short-lived by design; the refresh flow is what keeps sessions alive. */
  @IsString()
  @IsNotEmpty()
  JWT_ACCESS_TTL: string = '15m';

  @IsString()
  @IsNotEmpty()
  JWT_REFRESH_TTL: string = '30d';

  @IsString()
  @IsNotEmpty()
  JWT_ISSUER: string = 'success-project-api';

  @IsString()
  @IsNotEmpty()
  JWT_AUDIENCE: string = 'success-project-web';

  @Transform(toInt)
  @IsInt()
  @Min(12, { message: 'BCRYPT_ROUNDS must be at least 12' })
  @Max(20)
  BCRYPT_ROUNDS: number = 12;

  // ---------------------------------------------------------------------------
  // Account protection
  // ---------------------------------------------------------------------------

  @Transform(toInt)
  @IsInt()
  @Min(1)
  AUTH_MAX_FAILED_LOGINS: number = 5;

  @Transform(toInt)
  @IsInt()
  @Min(1)
  AUTH_LOCKOUT_BASE_SECONDS: number = 60;

  @Transform(toInt)
  @IsInt()
  @Min(1)
  AUTH_LOCKOUT_MAX_SECONDS: number = 3600;

  // ---------------------------------------------------------------------------
  // URLs / CORS
  // ---------------------------------------------------------------------------

  @IsUrl({ require_tld: false, protocols: ['http', 'https'] })
  FRONTEND_URL!: string;

  @IsUrl({ require_tld: false, protocols: ['http', 'https'] })
  BACKEND_URL: string = 'http://localhost:3001';

  /**
   * Extra comma-separated origins allowed through CORS, on top of
   * FRONTEND_URL. Parsed into an explicit allowlist — never `undefined`.
   */
  @IsOptional()
  @IsString()
  CORS_ADDITIONAL_ORIGINS?: string;

  /**
   * Number of reverse proxies in front of the app. Must be exact: too high
   * lets a client spoof `X-Forwarded-For` and evade IP rate limits; too low
   * (0 behind a PaaS) makes every user share the proxy's IP, so the per-IP
   * throttles block everyone together.
   *
   * No default on purpose: in production it MUST be set explicitly (0 is a
   * valid explicit answer for a directly-exposed server). Typical values:
   * Render 1, Railway 1, Fly.io 1, Heroku 1, Cloudflare -> origin 1,
   * Cloudflare + a load balancer 2, nginx on the same box in front of the app 1.
   */
  @IsOptional()
  @Transform(toInt)
  @IsInt()
  @Min(0)
  @Max(10)
  TRUST_PROXY_HOPS?: number;

  @IsString()
  @IsNotEmpty()
  BODY_LIMIT: string = '100kb';

  // ---------------------------------------------------------------------------
  // Cache. Redis when a URL is given, in-process LRU otherwise.
  // ---------------------------------------------------------------------------

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  REDIS_URL?: string;

  @Transform(toInt)
  @IsInt()
  @Min(0)
  CACHE_TTL_SECONDS: number = 30;

  // ---------------------------------------------------------------------------
  // Payment gateways. Optional in development/test so the API can boot without
  // live credentials; required in production (see validateEnvironment).
  // ---------------------------------------------------------------------------

  @IsOptional() @IsString() PAYSTACK_SECRET_KEY?: string;
  @IsOptional() @IsString() PAYSTACK_PUBLIC_KEY?: string;
  @IsOptional() @IsString() PAYSTACK_WEBHOOK_SECRET?: string;

  @IsOptional() @IsString() KORA_SECRET_KEY?: string;
  @IsOptional() @IsString() KORA_PUBLIC_KEY?: string;
  /** @deprecated Unused: Korapay signs webhooks with KORA_SECRET_KEY. Still accepted so existing .env files boot. */
  @IsOptional() @IsString() KORA_WEBHOOK_SECRET?: string;
  /** Server-side charge-encryption key. Never exposed to clients. */
  @IsOptional() @IsString() KORA_ENCRYPTION_KEY?: string;

  @IsOptional() @IsString() NOWPAYMENTS_API_KEY?: string;
  @IsOptional() @IsString() NOWPAYMENTS_IPN_SECRET?: string;
  @IsOptional() @IsString() NOWPAYMENTS_PUBLIC_KEY?: string;
  /**
   * NOWPayments API base. Unset = live (https://api.nowpayments.io/v1).
   * Set https://api-sandbox.nowpayments.io/v1 to test with SANDBOX keys.
   * Only those two values are accepted (no arbitrary hosts: the API key is
   * sent to this URL).
   */
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => {
    if (typeof value !== 'string' || value.trim() === '') return undefined;
    return normaliseNowPaymentsBaseUrl(value) ?? value;
  })
  @IsIn(NOWPAYMENTS_ALLOWED_BASE_URLS, {
    message: `NOWPAYMENTS_BASE_URL must be one of: ${NOWPAYMENTS_ALLOWED_BASE_URLS.join(', ')}`,
  })
  NOWPAYMENTS_BASE_URL?: string;

  /**
   * Shared secret the Nuxt SERVER sends as X-SSR-Auth (with the visitor IP in
   * X-SSR-Client-IP) so server-side-rendered API calls are rate-limited per
   * visitor instead of all sharing the Nuxt server's IP. Optional; >= 32 chars.
   * Must never reach the browser (Nuxt private runtimeConfig only).
   */
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' && value.trim() === '' ? undefined : value,
  )
  @IsString()
  @MinLength(32)
  SSR_PROXY_SECRET?: string;

  /**
   * Trust Cloudflare's CF-IPCountry header on direct requests (promotion
   * country targeting). Only safe when the API itself sits behind Cloudflare;
   * otherwise any client can set it. Default false: the country then comes
   * only from X-SSR-Client-Country with a valid X-SSR-Auth.
   */
  @Transform(toBoolean)
  @IsBoolean()
  TRUST_CF_IPCOUNTRY: boolean = false;

  /** Rejects webhooks whose signed timestamp is older than this (replay guard). */
  @Transform(toInt)
  @IsInt()
  @Min(30)
  WEBHOOK_TOLERANCE_SECONDS: number = 300;

  // ---------------------------------------------------------------------------
  // Web push (VAPID). All optional: when any is missing/invalid the
  // notifications module boots in DISABLED mode (logs once) instead of
  // failing startup. Generate keys with `npx web-push generate-vapid-keys`.
  // ---------------------------------------------------------------------------

  @IsOptional() @IsString() VAPID_PUBLIC_KEY?: string;
  @IsOptional() @IsString() VAPID_PRIVATE_KEY?: string;
  /** `mailto:ops@example.com` or an https URL; identifies you to push services. */
  @IsOptional() @IsString() VAPID_SUBJECT?: string;
  /** Extra comma-separated push-service host suffixes (e.g. `.push.example.net`). */
  @IsOptional() @IsString() PUSH_EXTRA_ENDPOINT_SUFFIXES?: string;
  /**
   * Dedicated key for encrypting stored push subscriptions (AES-256-GCM, key
   * derived with HKDF). REQUIRED whenever push is enabled (a missing key
   * disables push with an error; production refuses to boot). Min 32 chars,
   * e.g. `openssl rand -base64 48`. Independent of the VAPID pair.
   */
  @IsOptional()
  // `.env.example` ships `PUSH_ENCRYPTION_KEY=` (empty): treat that as unset,
  // otherwise copying the template verbatim fails boot on MinLength.
  @Transform(({ value }: { value: unknown }) =>
    value === '' ? undefined : value,
  )
  @IsString()
  @MinLength(32, {
    message: 'PUSH_ENCRYPTION_KEY must be at least 32 characters',
  })
  PUSH_ENCRYPTION_KEY?: string;

  // ---------------------------------------------------------------------------
  // Email
  // ---------------------------------------------------------------------------

  /** Which provider sends mail. Falls back to log-only if its key is unset. */
  @IsIn(['resend', 'sendgrid'])
  EMAIL_PROVIDER: string = 'resend';

  @IsOptional() @IsString() RESEND_API_KEY?: string;
  /** Resend free tier: use onboarding@resend.dev until a domain is verified. */
  @IsOptional() @IsString() EMAIL_FROM_EMAIL?: string;
  @IsOptional() @IsString() EMAIL_FROM_NAME?: string;
  /** Absolute https URL of the PNG logo shown in every email (default: <FRONTEND_URL>/android-chrome-192x192.png). */
  @IsOptional() @IsString() EMAIL_LOGO_URL?: string;

  /** Minimum gap between sends (Resend free tier allows ~2 req/s). */
  @Transform(toInt)
  @IsInt()
  @Min(0)
  EMAIL_MIN_INTERVAL_MS: number = 600;

  /** Soft daily cap; low-priority mail (reminders) is deferred once reached. */
  @Transform(toInt)
  @IsInt()
  @Min(1)
  EMAIL_DAILY_LIMIT: number = 100;

  @Transform(toInt)
  @IsInt()
  @Min(0)
  @Max(10)
  EMAIL_MAX_RETRIES: number = 4;

  @IsOptional() @IsString() SENDGRID_API_KEY?: string;
  @IsOptional() @IsString() SENDGRID_FROM_EMAIL?: string;
  @IsOptional() @IsString() SENDGRID_FROM_NAME?: string;

  // ---------------------------------------------------------------------------
  // Seeding
  // ---------------------------------------------------------------------------

  @Transform(toBoolean)
  @IsBoolean()
  SEED_ADMIN: boolean = false;

  @ValidateIf((o: EnvironmentVariables) => o.SEED_ADMIN)
  @IsString()
  @IsNotEmpty({ message: 'ADMIN_EMAIL is required when SEED_ADMIN is enabled' })
  ADMIN_EMAIL?: string;

  @ValidateIf((o: EnvironmentVariables) => o.SEED_ADMIN)
  @IsString()
  @MinLength(12, {
    message: 'ADMIN_PASSWORD must be at least 12 characters',
  })
  ADMIN_PASSWORD?: string;

  @Transform(toBoolean)
  @IsBoolean()
  SEED_CATALOGUES: boolean = true;

  /**
   * Leave unset to get the sane default: docs on outside production, off in
   * production. Set explicitly to override either way.
   */
  @IsOptional()
  @Transform(toBoolean)
  @IsBoolean()
  SWAGGER_ENABLED?: boolean;

  @IsString()
  @IsNotEmpty()
  LOG_LEVEL: string = 'info';
}

/**
 * Cross-field rules that `class-validator` decorators cannot express cleanly.
 * Every one of these is a condition under which the app would otherwise boot
 * in an insecure state.
 */
function crossFieldErrors(env: EnvironmentVariables): string[] {
  const errors: string[] = [];
  const isProd = env.NODE_ENV === NodeEnv.Production;

  if (isProd && env.DB_SYNCHRONIZE) {
    errors.push(
      'DB_SYNCHRONIZE must be false when NODE_ENV=production. Schema sync can ' +
        'drop columns and data; use `npm run migration:run` instead.',
    );
  }

  // --- web push -------------------------------------------------------------
  for (const entry of (env.PUSH_EXTRA_ENDPOINT_SUFFIXES ?? '')
    .split(',')
    .map((e) => e.trim())
    .filter(Boolean)) {
    if (!isAcceptableExtraSuffix(entry)) {
      errors.push(
        `PUSH_EXTRA_ENDPOINT_SUFFIXES entry "${entry}" is a bare TLD or a public/shared-hosting suffix; ` +
          'use a specific push-service domain such as push.example.net.',
      );
    }
  }
  if (isProd && env.VAPID_PRIVATE_KEY && !env.PUSH_ENCRYPTION_KEY) {
    errors.push(
      'PUSH_ENCRYPTION_KEY is required when web push is configured (VAPID_* set) in production.',
    );
  }

  if (isProd && env.TRUST_PROXY_HOPS === undefined) {
    errors.push(
      'TRUST_PROXY_HOPS must be set explicitly in production (0 = app is exposed directly; ' +
        '1 = one proxy/PaaS router such as Render, Railway, Fly.io, Heroku or Cloudflare-to-origin). ' +
        'Left unset, every client behind the proxy shares one IP and the per-IP rate limits ' +
        'would block all users together.',
    );
  }

  if (isProd) {
    // A production deployment that cannot verify a webhook signature is a
    // deployment where anyone can forge a "payment succeeded" callback.
    const gateways: Array<[string, Array<[string, string | undefined]>]> = [
      [
        'Paystack',
        [
          ['PAYSTACK_SECRET_KEY', env.PAYSTACK_SECRET_KEY],
          ['PAYSTACK_PUBLIC_KEY', env.PAYSTACK_PUBLIC_KEY],
          ['PAYSTACK_WEBHOOK_SECRET', env.PAYSTACK_WEBHOOK_SECRET],
        ],
      ],
      [
        'Korapay',
        [
          ['KORA_SECRET_KEY', env.KORA_SECRET_KEY],
          ['KORA_PUBLIC_KEY', env.KORA_PUBLIC_KEY],
        ],
      ],
      [
        'NOWPayments',
        [
          ['NOWPAYMENTS_API_KEY', env.NOWPAYMENTS_API_KEY],
          ['NOWPAYMENTS_IPN_SECRET', env.NOWPAYMENTS_IPN_SECRET],
        ],
      ],
    ];

    for (const [name, vars] of gateways) {
      const present = vars.filter(([, v]) => !!v);
      // Partially-configured is always a mistake; fully absent is a deliberate
      // "this gateway is switched off" and is allowed.
      if (present.length > 0 && present.length !== vars.length) {
        const missing = vars.filter(([, v]) => !v).map(([k]) => k);
        errors.push(
          `${name} is partially configured in production. Missing: ${missing.join(', ')}.`,
        );
      }
    }

    if (env.FRONTEND_URL?.startsWith('http://')) {
      errors.push('FRONTEND_URL must use https in production.');
    }
  }

  return errors;
}

/**
 * `ConfigModule.forRoot({ validate })` hook. Throws — and therefore aborts
 * boot — if the environment is incomplete or internally inconsistent.
 */
export function validateEnvironment(
  raw: Record<string, unknown>,
): EnvironmentVariables {
  const env = plainToInstance(EnvironmentVariables, raw, {
    enableImplicitConversion: false,
    exposeDefaultValues: true,
    // `process.env` carries hundreds of unrelated OS variables; drop them so
    // forbidNonWhitelisted-style noise never blocks boot.
    excludeExtraneousValues: false,
  });

  const failures = validateSync(env, {
    skipMissingProperties: false,
    whitelist: false,
    forbidNonWhitelisted: false,
  });

  const messages = failures.flatMap((f) =>
    Object.values(f.constraints ?? { unknown: `${f.property} is invalid` }),
  );

  messages.push(...crossFieldErrors(env));

  if (messages.length > 0) {
    throw new Error(
      `Invalid environment configuration:\n  - ${messages.join('\n  - ')}\n\n` +
        `See backend/.env.example for the full list of supported variables.`,
    );
  }

  return env;
}
