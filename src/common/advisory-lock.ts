import { Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';

/**
 * Runs `work` only if this instance wins a Postgres session advisory lock.
 *
 * Same approach as the subscription-expiry cron: the lock is taken on a
 * dedicated connection and released automatically if that connection dies, so
 * a crashed instance can never wedge the job, and N instances ticking at the
 * same moment run it exactly once.
 */
export async function withAdvisoryLock(
  dataSource: DataSource,
  key: number,
  label: string,
  logger: Logger,
  work: () => Promise<void>,
): Promise<void> {
  const runner = dataSource.createQueryRunner();
  await runner.connect();
  try {
    const res = (await runner.query(
      'SELECT pg_try_advisory_lock($1) AS locked',
      [key],
    )) as Array<{ locked: boolean }>;
    if (!res[0]?.locked) {
      logger.debug(`Skipping ${label}: another instance holds the lock`);
      return;
    }
    try {
      await work();
    } catch (error) {
      logger.error(
        `Error during ${label}`,
        error instanceof Error ? error.stack : String(error),
      );
    } finally {
      await runner
        .query('SELECT pg_advisory_unlock($1)', [key])
        .catch(() => undefined);
    }
  } finally {
    await runner.release();
  }
}
