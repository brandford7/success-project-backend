import 'reflect-metadata';
import { config as loadEnv } from 'dotenv';
import { join } from 'path';
import { DataSource, DataSourceOptions } from 'typeorm';
import { ConfigService } from '@nestjs/config';
import { AppConfigService } from '../config/app-config.service';
import { validateEnvironment } from '../config/env.validation';
import { buildTypeOrmOptions } from './typeorm-options';

/**
 * Standalone DataSource for the TypeORM CLI (`migration:generate`,
 * `migration:run`, `migration:revert`).
 *
 * This runs outside the Nest DI container, so it bootstraps config by hand —
 * but through the *same* validator and the *same* options builder the app
 * uses, so migrations are always generated against the real runtime schema.
 */
loadEnv();

const validated = validateEnvironment(process.env);

// AppConfigService only needs `get`, so a minimal stand-in is enough here.
const configService = new AppConfigService(new ConfigService(validated));

// Resolve to .ts when invoked through ts-node, .js when run from dist.
const isTs = __filename.endsWith('.ts');
const ext = isTs ? 'ts' : 'js';
const root = join(__dirname, '..');

const appOptions = buildTypeOrmOptions(configService, {
  entities: [join(root, `**/*.entity.${ext}`)],
  migrations: [join(root, `database/migrations/*.${ext}`)],
}) as DataSourceOptions & { extra?: Record<string, unknown> };

// Migrations must NOT inherit the app's 15 s statement timeout: a type
// conversion or index build on a large table would be killed and the whole
// run rolled back. MIGRATION_STATEMENT_TIMEOUT_MS (default 0 = no timeout)
// applies to this CLI / release-job data source only.
const migrationTimeoutMs = configService.migrationStatementTimeoutMs;
const appExtra: Record<string, unknown> =
  (appOptions as { extra?: Record<string, unknown> }).extra ?? {};
export const dataSourceOptions = {
  ...appOptions,
  extra: {
    ...appExtra,
    statement_timeout: migrationTimeoutMs,
    query_timeout: migrationTimeoutMs > 0 ? migrationTimeoutMs : undefined,
  },
} as DataSourceOptions;

const dataSource = new DataSource(dataSourceOptions);

export default dataSource;
