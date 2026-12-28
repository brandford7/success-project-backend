import { Injectable } from '@nestjs/common';
import { BRAND_NAME } from '../common/brand';
import { ConfigService } from '@nestjs/config';
import { EnvironmentVariables, NodeEnv } from './env.validation';
import { isAcceptableExtraSuffix } from '../notifications/endpoint-policy';

/**
 * Typed, validated read access to configuration.
 *
 * Everything here is guaranteed to have passed `validateEnvironment` at boot,
 * so these getters never return `undefined` for a required value and callers
 * don't need `getOrThrow` / `!` / `as string` casts. It also keeps
 * `process.env` reads out of feature code, which is what allowed things like
 * an `undefined` CORS origin to slip through previously.
 */
@Injectable()
export class AppConfigService {
  constructor(private readonly config: ConfigService<EnvironmentVariables>) {}

  private get<K extends keyof EnvironmentVariables>(
    key: K,
  ): EnvironmentVariables[K] {
    return this.config.get(key, { infer: true }) as EnvironmentVariables[K];
  }

  // --- environment ----------------------------------------------------------

  get nodeEnv(): NodeEnv {
    return this.get('NODE_ENV');
  }
  get isProduction(): boolean {
    return this.nodeEnv === NodeEnv.Production;
  }
  get isTest(): boolean {
    return this.nodeEnv === NodeEnv.Test;
  }
  get isDevelopment(): boolean {
    return this.nodeEnv === NodeEnv.Development;
  }
  get port(): number {
    return this.get('PORT');
  }
  get logLevel(): string {
    return this.get('LOG_LEVEL');
  }

  get swaggerEnabled(): boolean {
    // Unset means "docs everywhere except production".
    return this.get('SWAGGER_ENABLED') ?? !this.isProduction;
  }

  // --- database -------------------------------------------------------------

  get databaseUrl(): string | undefined {
    return this.get('DB_URL');
  }
  get dbHost(): string | undefined {
    return this.get('DB_HOST');
  }
  get dbPort(): number {
    return this.get('DB_PORT');
  }
  get dbUsername(): string | undefined {
    return this.get('DB_USERNAME');
  }
  get dbPassword(): string | undefined {
    return this.get('DB_PASSWORD');
  }
  get dbName(): string | undefined {
    return this.get('DB_NAME');
  }
  get dbSsl(): boolean {
    return this.get('DB_SSL');
  }
  get dbSslRejectUnauthorized(): boolean {
    return this.get('DB_SSL_REJECT_UNAUTHORIZED');
  }
  get dbSslCa(): string | undefined {
    // Allow a single-line PEM in .env with literal "\n" sequences.
    return this.get('DB_SSL_CA')?.replace(/\\n/g, '\n');
  }
  get dbConnectionTimeoutMs(): number {
    return this.get('DB_CONNECTION_TIMEOUT_MS');
  }
  get dbPoolSize(): number {
    return this.get('DB_POOL_SIZE');
  }
  get ssrProxySecret(): string | undefined {
    return this.get('SSR_PROXY_SECRET');
  }
  /** Trust CF-IPCountry on direct requests (only when the API is behind Cloudflare). */
  get trustCfIpCountry(): boolean {
    return this.get('TRUST_CF_IPCOUNTRY') === true;
  }
  get migrationStatementTimeoutMs(): number {
    return this.get('MIGRATION_STATEMENT_TIMEOUT_MS');
  }
  get dbStatementTimeoutMs(): number {
    return this.get('DB_STATEMENT_TIMEOUT_MS');
  }

  /**
   * Schema auto-sync. Returns false in production unconditionally — the env
   * validator already rejects the combination, this is defence in depth so no
   * code path can ever hand `synchronize: true` to TypeORM against prod.
   */
  get dbSynchronize(): boolean {
    if (this.isProduction) return false;
    return this.get('DB_SYNCHRONIZE');
  }

  get dbLogging(): boolean {
    return this.isDevelopment;
  }

  // --- auth / jwt -----------------------------------------------------------

  get jwtSecret(): string {
    return this.get('JWT_SECRET');
  }
  get jwtAccessTtl(): string {
    return this.get('JWT_ACCESS_TTL');
  }
  get jwtRefreshTtl(): string {
    return this.get('JWT_REFRESH_TTL');
  }
  get jwtIssuer(): string {
    return this.get('JWT_ISSUER');
  }
  get jwtAudience(): string {
    return this.get('JWT_AUDIENCE');
  }
  get bcryptRounds(): number {
    return this.get('BCRYPT_ROUNDS');
  }
  get maxFailedLogins(): number {
    return this.get('AUTH_MAX_FAILED_LOGINS');
  }
  get lockoutBaseSeconds(): number {
    return this.get('AUTH_LOCKOUT_BASE_SECONDS');
  }
  get lockoutMaxSeconds(): number {
    return this.get('AUTH_LOCKOUT_MAX_SECONDS');
  }

  // --- urls / network -------------------------------------------------------

  get frontendUrl(): string {
    return this.get('FRONTEND_URL');
  }
  get backendUrl(): string {
    return this.get('BACKEND_URL');
  }
  /** 0 outside production when unset (validated as explicit in production). */
  get trustProxyHops(): number {
    return this.get('TRUST_PROXY_HOPS') ?? 0;
  }
  get trustProxyConfigured(): boolean {
    return this.get('TRUST_PROXY_HOPS') !== undefined;
  }
  get bodyLimit(): string {
    return this.get('BODY_LIMIT');
  }

  /**
   * The explicit CORS allowlist. Built from validated values only, so it can
   * never contain `undefined` — which previously made the origin check behave
   * unpredictably.
   */
  get corsOrigins(): string[] {
    const extra = (this.get('CORS_ADDITIONAL_ORIGINS') ?? '')
      .split(',')
      .map((o) => o.trim())
      .filter((o) => o.length > 0);

    const origins = [this.frontendUrl, ...extra];

    if (!this.isProduction) {
      // Local dev servers (Nuxt defaults to 3000).
      origins.push('http://localhost:3000', 'http://127.0.0.1:3000');
    }

    return [...new Set(origins)];
  }

  // --- cache ----------------------------------------------------------------

  get redisUrl(): string | undefined {
    return this.get('REDIS_URL');
  }
  get cacheTtlSeconds(): number {
    return this.get('CACHE_TTL_SECONDS');
  }

  // --- payments -------------------------------------------------------------

  get paystack() {
    return {
      secretKey: this.get('PAYSTACK_SECRET_KEY'),
      publicKey: this.get('PAYSTACK_PUBLIC_KEY'),
      webhookSecret: this.get('PAYSTACK_WEBHOOK_SECRET'),
    };
  }

  get kora() {
    return {
      secretKey: this.get('KORA_SECRET_KEY'),
      publicKey: this.get('KORA_PUBLIC_KEY'),
      webhookSecret: this.get('KORA_WEBHOOK_SECRET'),
      // Deliberately not surfaced on any public endpoint.
      encryptionKey: this.get('KORA_ENCRYPTION_KEY'),
    };
  }

  get nowPayments() {
    return {
      apiKey: this.get('NOWPAYMENTS_API_KEY'),
      ipnSecret: this.get('NOWPAYMENTS_IPN_SECRET'),
      publicKey: this.get('NOWPAYMENTS_PUBLIC_KEY'),
      /** Live or sandbox API base (validated at boot); undefined = live. */
      baseUrl: this.get('NOWPAYMENTS_BASE_URL'),
    };
  }

  get webhookToleranceSeconds(): number {
    return this.get('WEBHOOK_TOLERANCE_SECONDS');
  }

  // --- email ----------------------------------------------------------------

  /**
   * VAPID configuration for web push. `undefined` means "not configured";
   * format validation (and therefore disabled mode) lives in
   * PushSenderService so a bad value degrades to disabled instead of
   * aborting boot.
   */
  get vapid() {
    return {
      publicKey: this.get('VAPID_PUBLIC_KEY')?.trim() || undefined,
      privateKey: this.get('VAPID_PRIVATE_KEY')?.trim() || undefined,
      subject: this.get('VAPID_SUBJECT')?.trim() || undefined,
    };
  }

  get pushExtraEndpointSuffixes(): string[] {
    // Defensive: env validation already rejects broad entries; never trust one
    // that slipped through (e.g. validation bypassed in a custom bootstrap).
    return (this.get('PUSH_EXTRA_ENDPOINT_SUFFIXES') ?? '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter((s) => s.length > 0 && isAcceptableExtraSuffix(s));
  }

  /** Dedicated storage-encryption key for push subscriptions (see env schema). */
  get pushEncryptionKey(): string | undefined {
    return this.get('PUSH_ENCRYPTION_KEY')?.trim() || undefined;
  }

  get email() {
    return {
      provider: this.get('EMAIL_PROVIDER') as 'resend' | 'sendgrid',
      resendApiKey: this.get('RESEND_API_KEY'),
      fromEmail:
        this.get('EMAIL_FROM_EMAIL') ??
        this.get('SENDGRID_FROM_EMAIL') ??
        'onboarding@resend.dev',
      fromName:
        this.get('EMAIL_FROM_NAME') ??
        this.get('SENDGRID_FROM_NAME') ??
        BRAND_NAME,
      logoUrl: this.emailLogoUrl(),
      minIntervalMs: this.get('EMAIL_MIN_INTERVAL_MS'),
      dailyLimit: this.get('EMAIL_DAILY_LIMIT'),
      maxRetries: this.get('EMAIL_MAX_RETRIES'),
    };
  }

  /**
   * Email clients can only load images from public https addresses, so the
   * logo is used only when it resolves to one (never localhost or http).
   */
  private emailLogoUrl(): string | undefined {
    const explicit = this.get('EMAIL_LOGO_URL')?.trim();
    const frontend = this.get('FRONTEND_URL')?.replace(/\/+$/, '');
    const url =
      explicit || (frontend ? `${frontend}/android-chrome-192x192.png` : '');
    if (!/^https:\/\//i.test(url)) return undefined;
    if (/^https:\/\/(localhost|127\.|0\.0\.0\.0)/i.test(url)) return undefined;
    return url;
  }

  get sendgrid() {
    return {
      apiKey: this.get('SENDGRID_API_KEY'),
      fromEmail: this.get('SENDGRID_FROM_EMAIL') ?? 'noreply@example.com',
      fromName: this.get('SENDGRID_FROM_NAME') ?? BRAND_NAME,
    };
  }

  // --- seeding --------------------------------------------------------------

  get seedAdmin(): boolean {
    return this.get('SEED_ADMIN');
  }
  get adminEmail(): string | undefined {
    return this.get('ADMIN_EMAIL');
  }
  get adminPassword(): string | undefined {
    return this.get('ADMIN_PASSWORD');
  }
  get seedCatalogues(): boolean {
    return this.get('SEED_CATALOGUES');
  }
}
