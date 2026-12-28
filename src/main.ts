import 'reflect-metadata';
import { BRAND_NAME } from './common/brand';
import { NestFactory } from '@nestjs/core';
import {
  Logger,
  ValidationPipe,
  VersioningType,
  VERSION_NEUTRAL,
} from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { NestExpressApplication } from '@nestjs/platform-express';
import { json, urlencoded } from 'express';
import type { IncomingMessage, ServerResponse } from 'http';
import helmet from 'helmet';
// CJS modules that `export =` — `import x = require()` is the correct form
// without esModuleInterop (a default import is undefined at runtime).
// eslint-disable-next-line @typescript-eslint/no-require-imports
import compression = require('compression');
// eslint-disable-next-line @typescript-eslint/no-require-imports
import cookieParser = require('cookie-parser');
import { Logger as PinoLogger } from 'nestjs-pino';
import { AppModule } from './app.module';
import { AppConfigService } from './config/app-config.service';
import { WEBHOOK_RAW_BODY_PATHS } from './payments/webhook-raw-body.constants';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    // Nest's built-in body parser is disabled: it ignored BODY_LIMIT and
    // pre-empted our parser. The explicit json() below applies the limit AND
    // stashes `req.rawBody` for webhook routes (gateway signatures are HMACs
    // over the exact bytes sent, so they can't be checked against a
    // re-serialised object).
    bodyParser: false,
    bufferLogs: true,
  });

  // Route every Nest logger call through pino (structured JSON, redaction,
  // request-id correlation).
  app.useLogger(app.get(PinoLogger));

  const config = app.get(AppConfigService);
  const logger = new Logger('Bootstrap');

  // ---------------------------------------------------------------------------
  // Security headers
  // ---------------------------------------------------------------------------
  app.use(
    helmet({
      // This is a JSON API: it never serves HTML, so a restrictive CSP costs
      // nothing. Swagger UI needs inline styles/scripts, so it is relaxed
      // only when docs are actually enabled.
      contentSecurityPolicy: config.swaggerEnabled
        ? undefined
        : {
            directives: {
              defaultSrc: ["'none'"],
              frameAncestors: ["'none'"],
            },
          },
      crossOriginEmbedderPolicy: false,
      // Browsers must not sniff a JSON error body as HTML.
      noSniff: true,
      referrerPolicy: { policy: 'no-referrer' },
      hsts: config.isProduction
        ? { maxAge: 31_536_000, includeSubDomains: true, preload: true }
        : false,
    }),
  );

  // ---------------------------------------------------------------------------
  // Proxy awareness — must be exact. Trusting more hops than actually exist
  // lets a client spoof X-Forwarded-For and defeat per-IP rate limiting.
  // ---------------------------------------------------------------------------
  if (config.trustProxyHops > 0) {
    app.set('trust proxy', config.trustProxyHops);
    logger.log(`Trusting ${config.trustProxyHops} reverse proxy hop(s)`);
  } else {
    app.set('trust proxy', false);
    if (!config.trustProxyConfigured) {
      // Production refuses to boot without an explicit value (env
      // validation); outside production just make the default visible.
      logger.warn(
        'TRUST_PROXY_HOPS is not set: client IPs are taken from the socket. ' +
          'Behind a reverse proxy / PaaS this makes every user share one IP.',
      );
    }
  }

  // ---------------------------------------------------------------------------
  // Body parsing. Bounded, and with the raw buffer preserved for webhooks.
  // ---------------------------------------------------------------------------
  const limit = config.bodyLimit;

  // Only retain the raw bytes for the webhook routes that need to verify a
  // signature — holding them for every request would waste memory and keep
  // payment payloads in process memory longer than necessary.
  type RawBodyCarrier = IncomingMessage & {
    originalUrl?: string;
    rawBody?: Buffer;
  };

  const captureRawBody = (
    req: IncomingMessage,
    _res: ServerResponse,
    buf: Buffer,
  ): void => {
    const carrier = req as RawBodyCarrier;
    const url = carrier.originalUrl ?? carrier.url;
    if (typeof url !== 'string') return;
    if (WEBHOOK_RAW_BODY_PATHS.some((path) => url.includes(path))) {
      carrier.rawBody = buf;
    }
  };

  app.use(json({ limit, verify: captureRawBody }));
  app.use(urlencoded({ extended: true, limit }));
  app.use(cookieParser());
  app.use(compression());

  // ---------------------------------------------------------------------------
  // Routing
  // ---------------------------------------------------------------------------
  app.setGlobalPrefix('api');

  // VERSION_NEUTRAL default: every existing route stays at /api/... exactly as
  // the deployed frontend expects, while new controllers can opt in to
  // /api/v1/... via @Version('1'). Versioning for free, zero breakage.
  app.enableVersioning({
    type: VersioningType.URI,
    prefix: 'v',
    defaultVersion: VERSION_NEUTRAL,
  });

  // ---------------------------------------------------------------------------
  // Strict CORS — an explicit allowlist built from validated config. The
  // previous array could contain `undefined` (when FRONTEND_URL was unset),
  // which makes the origin check unpredictable.
  // ---------------------------------------------------------------------------
  const allowedOrigins = config.corsOrigins;
  app.enableCors({
    origin: (origin, callback) => {
      // No Origin header: same-origin / curl / server-to-server (incl. gateway
      // webhooks). Not a browser cross-origin request, so nothing to police.
      if (!origin) return callback(null, true);
      if (allowedOrigins.includes(origin)) return callback(null, true);
      return callback(null, false);
    },
    credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: [
      'Content-Type',
      'Authorization',
      'X-Request-Id',
      'Idempotency-Key',
    ],
    // Retry-After / X-RateLimit-* must be readable cross-origin so the client
    // can wait and retry after a 429 (or a 503 when the DB pool is busy).
    exposedHeaders: [
      'X-Request-Id',
      'Retry-After',
      'X-RateLimit-Limit',
      'X-RateLimit-Remaining',
      'X-RateLimit-Reset',
    ],
    maxAge: 600,
  });
  logger.log(`CORS allowlist: ${allowedOrigins.join(', ')}`);

  // ---------------------------------------------------------------------------
  // Validation
  // ---------------------------------------------------------------------------
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      // Reject unknown values rather than silently coercing them.
      forbidUnknownValues: true,
      transformOptions: {
        // NOTE: implicit conversion is deliberately OFF. With it on,
        // `@IsBoolean()` fields accept any string and `@IsInt()` fields
        // accept garbage that coerces to NaN. Every DTO now declares explicit
        // `@Type(() => ...)` / `@Transform(...)` instead.
        enableImplicitConversion: false,
      },
      validationError: {
        // Never echo the submitted value back in an error — for auth DTOs
        // that would put passwords into error responses and logs.
        target: false,
        value: false,
      },
    }),
  );

  // ---------------------------------------------------------------------------
  // OpenAPI
  // ---------------------------------------------------------------------------
  if (config.swaggerEnabled) {
    const docConfig = new DocumentBuilder()
      .setTitle(`${BRAND_NAME} API`)
      .setDescription(
        `${BRAND_NAME}: football tips and predictions for adults (18+). ` +
          'Admins publish tips, users browse free tips, VIP subscribers ' +
          'unlock premium tips, and the gamification module scores user ' +
          'predictions. Tips are opinions, not guarantees.',
      )
      .setVersion('1.0')
      .addBearerAuth(
        {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'JWT',
          description: 'Access token from POST /api/auth/login',
        },
        'access-token',
      )
      .addTag('auth', 'Registration, login, token rotation, sessions')
      .addTag('users', 'Profile and admin user management')
      .addTag('tips', 'Football tips feed (free + VIP)')
      .addTag('subscriptions', 'Plans, subscriptions, entitlements')
      .addTag('payments', 'Gateway checkout and webhooks')
      .addTag('gamification', 'Predictions, points, badges, leaderboards')
      .addTag('promotions', 'Partner promotions, affiliate redirects')
      .addTag('health', 'Liveness and readiness probes')
      .build();

    const document = SwaggerModule.createDocument(app, docConfig);
    SwaggerModule.setup('api/docs', app, document, {
      swaggerOptions: { persistAuthorization: true },
    });
    logger.log(`API docs at /api/docs`);
  }

  // ---------------------------------------------------------------------------
  // Graceful shutdown. Lets Nest run OnModuleDestroy/BeforeApplicationShutdown
  // so in-flight requests finish, the DB pool drains and cron jobs stop
  // instead of being killed mid-write.
  // ---------------------------------------------------------------------------
  app.enableShutdownHooks();

  const server = await app.listen(config.port, '0.0.0.0');
  // Finish in-flight requests on SIGTERM rather than dropping connections.
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;

  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.once(signal, () => {
      logger.log(`${signal} received — shutting down gracefully`);
      void app.close().then(
        () => process.exit(0),
        (err) => {
          logger.error('Error during shutdown', err);
          process.exit(1);
        },
      );
    });
  }

  logger.log(
    `Application running on port ${config.port} (${config.nodeEnv}) — base path /api`,
  );
}

void bootstrap();
