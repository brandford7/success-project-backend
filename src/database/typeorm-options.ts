import { TypeOrmModuleOptions } from '@nestjs/typeorm';
import { AppConfigService } from '../config/app-config.service';

/**
 * Single source of truth for TypeORM connection options, shared by the Nest
 * runtime (`app.module.ts`) and the CLI datasource used for migrations
 * (`data-source.ts`). Keeping one builder means the schema the CLI generates
 * migrations against is always the schema the app actually runs.
 */
export function buildTypeOrmOptions(
  config: AppConfigService,
  opts: { entities: unknown[]; migrations: unknown[] },
): TypeOrmModuleOptions {
  const common = {
    type: 'postgres' as const,
    entities: opts.entities as string[],
    migrations: opts.migrations as string[],
    migrationsTableName: 'typeorm_migrations',

    // Never auto-sync in production — AppConfigService hard-codes false there.
    synchronize: config.dbSynchronize,
    // Query logging prints bound parameters, which for auth queries means
    // password hashes and token digests. Development only.
    logging: config.dbLogging,

    // Run migrations explicitly via `npm run migration:run`, not on boot, so a
    // rolling deploy can't have two instances migrating concurrently.
    migrationsRun: false,

    // Certificate verification is ON by default; DB_SSL_REJECT_UNAUTHORIZED=false
    // opts out explicitly and DB_SSL_CA pins a private CA.
    ssl: config.dbSsl
      ? {
          rejectUnauthorized: config.dbSslRejectUnauthorized,
          ...(config.dbSslCa ? { ca: config.dbSslCa } : {}),
        }
      : false,

    extra: {
      // Connection pool ceiling. Postgres connections are expensive and
      // unbounded pools are a classic way to exhaust `max_connections`.
      max: config.dbPoolSize,
      // Reap idle clients so a traffic spike doesn't pin the pool forever.
      idleTimeoutMillis: 30_000,
      // Max wait for a free pooled connection; on expiry the request is shed
      // with 503 + Retry-After (see AllExceptionsFilter).
      connectionTimeoutMillis: config.dbConnectionTimeoutMs,
      // Server-side cap on any single query, so one pathological statement
      // cannot hold a connection (and its locks) indefinitely.
      statement_timeout: config.dbStatementTimeoutMs,
      query_timeout: config.dbStatementTimeoutMs,
    },
  };

  // A single DB_URL wins over the discrete parts when both are present.
  if (config.databaseUrl) {
    return { ...common, url: config.databaseUrl };
  }

  return {
    ...common,
    host: config.dbHost,
    port: config.dbPort,
    username: config.dbUsername,
    password: config.dbPassword,
    database: config.dbName,
  };
}
