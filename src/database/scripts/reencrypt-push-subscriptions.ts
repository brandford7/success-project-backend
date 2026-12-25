/**
 * One-off: re-encrypt push subscriptions from the legacy v1 key (derived from
 * VAPID_PRIVATE_KEY) to the dedicated v2 key (PUSH_ENCRYPTION_KEY).
 *
 *   npm run push:reencrypt              # DRY RUN: reports what would change
 *   npm run push:reencrypt -- --apply   # performs the upgrade
 *
 * Safe to re-run (rows already on v2 are skipped), runs in batches inside one
 * short transaction each, and verifies every value by decrypting the new
 * ciphertext before writing it. Rows that cannot be decrypted are LEFT
 * UNTOUCHED and reported (never deleted or revoked).
 *
 * Needs env: PUSH_ENCRYPTION_KEY, VAPID_PRIVATE_KEY (to read v1 rows) and the
 * normal DB_* settings. Run it once after setting PUSH_ENCRYPTION_KEY; after it
 * reports 0 remaining v1 rows the VAPID key no longer protects stored data.
 */
import 'reflect-metadata';
import { config as loadEnv } from 'dotenv';

/** Minimal structural type: `pg` ships no typings in this project. */
interface PgClient {
  connect(): Promise<void>;
  end(): Promise<void>;
  query<R = Record<string, string>>(
    sql: string,
    params?: unknown[],
  ): Promise<{ rows: R[]; rowCount: number | null }>;
}
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { Client } = require('pg') as {
  Client: new (config: Record<string, unknown>) => PgClient;
};
import {
  CipherKeys,
  cipherVersion,
  decrypt,
  deriveCurrentKey,
  deriveLegacyKey,
  encryptV2,
} from '../../notifications/push-cipher';

loadEnv();

const BATCH = 500;
const COLUMNS = ['endpointEnc', 'p256dhEnc', 'authEnc'] as const;

export interface ReencryptResult {
  scanned: number;
  upgraded: number;
  undecryptable: number;
  alreadyV2: number;
  /** Rows a user changed (re-subscribed) between our read and write: skipped, not overwritten. */
  changedSinceRead: number;
}

/** Core logic, parameterised so it can be unit-tested with a fake client. */
export async function reencryptAll(
  db: Pick<PgClient, 'query'>,
  keys: CipherKeys,
  apply: boolean,
): Promise<ReencryptResult> {
  if (!keys.current) throw new Error('PUSH_ENCRYPTION_KEY is required');
  const result: ReencryptResult = {
    scanned: 0,
    upgraded: 0,
    undecryptable: 0,
    alreadyV2: 0,
    changedSinceRead: 0,
  };

  let lastId = '00000000-0000-0000-0000-000000000000';
  for (;;) {
    const { rows } = await db.query<{
      id: string;
      endpointEnc: string;
      p256dhEnc: string;
      authEnc: string;
    }>(
      `SELECT id, "endpointEnc", "p256dhEnc", "authEnc"
         FROM push_subscriptions WHERE id > $1 ORDER BY id LIMIT ${BATCH}`,
      [lastId],
    );
    if (rows.length === 0) break;
    lastId = rows[rows.length - 1].id;

    if (apply) await db.query('BEGIN');
    try {
      for (const row of rows) {
        result.scanned++;
        if (COLUMNS.every((c) => cipherVersion(row[c]) === 'v2')) {
          result.alreadyV2++;
          continue;
        }
        try {
          const next = COLUMNS.map((c) => {
            const plain = decrypt(row[c], keys);
            const enc = encryptV2(plain, keys.current as Buffer);
            if (decrypt(enc, keys) !== plain) throw new Error('verify failed');
            return enc;
          });
          if (apply) {
            // Compare-and-swap: only write if all three ciphertexts are STILL
            // what we read. A user re-subscribing during the run replaces them
            // with fresh v2 values; an unconditional UPDATE by id would
            // overwrite those with values derived from the older read.
            const res = await db.query(
              `UPDATE push_subscriptions
                  SET "endpointEnc" = $2, "p256dhEnc" = $3, "authEnc" = $4
                WHERE id = $1
                  AND "endpointEnc" = $5 AND "p256dhEnc" = $6 AND "authEnc" = $7`,
              [row.id, ...next, row.endpointEnc, row.p256dhEnc, row.authEnc],
            );
            if ((res.rowCount ?? 0) === 0) {
              result.changedSinceRead++;
              continue;
            }
          }
          result.upgraded++;
        } catch {
          result.undecryptable++;
        }
      }
      if (apply) await db.query('COMMIT');
    } catch (error) {
      if (apply) await db.query('ROLLBACK');
      throw error;
    }
  }
  return result;
}

async function main(): Promise<void> {
  const apply = process.argv.includes('--apply');
  const current = process.env.PUSH_ENCRYPTION_KEY?.trim();
  const vapidPrivate = process.env.VAPID_PRIVATE_KEY?.trim();
  if (!current) {
    console.error('PUSH_ENCRYPTION_KEY is not set; nothing to do.');
    process.exit(1);
  }

  const client = new Client(
    process.env.DB_URL
      ? { connectionString: process.env.DB_URL }
      : {
          host: process.env.DB_HOST,
          port: Number(process.env.DB_PORT ?? 5432),
          user: process.env.DB_USERNAME,
          password: process.env.DB_PASSWORD,
          database: process.env.DB_NAME,
        },
  );
  await client.connect();
  try {
    const keys: CipherKeys = {
      current: deriveCurrentKey(current),
      legacy: vapidPrivate ? deriveLegacyKey(vapidPrivate) : undefined,
    };
    const r = await reencryptAll(client, keys, apply);
    console.log(
      `${apply ? 'APPLIED' : 'DRY RUN'}: scanned ${r.scanned}, ` +
        `${apply ? 'upgraded' : 'would upgrade'} ${r.upgraded}, ` +
        `already v2 ${r.alreadyV2}, changed since read (skipped) ${r.changedSinceRead}, ` +
        `undecryptable (left untouched) ${r.undecryptable}`,
    );
    if (r.changedSinceRead > 0)
      console.log(
        'Some rows changed while running; re-run --apply to pick them up.',
      );
    if (!apply && r.upgraded > 0)
      console.log('Re-run with --apply to perform the upgrade.');
    if (r.undecryptable > 0) {
      console.error(
        'Some rows could not be decrypted with the provided keys. They were NOT modified. ' +
          'Check that VAPID_PRIVATE_KEY is the key those rows were written with.',
      );
      process.exitCode = 2;
    }
  } finally {
    await client.end();
  }
}

if (require.main === module) {
  main().catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
}
