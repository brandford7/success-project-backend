import { PushCryptoService } from './push-crypto.service';
import {
  decrypt,
  deriveCurrentKey,
  deriveLegacyKey,
  encryptV1ForTests,
  cipherVersion,
} from './push-cipher';
import { reencryptAll } from '../database/scripts/reencrypt-push-subscriptions';

const ENC = 'k'.repeat(48);
const VAPID_PRIV = 'vapid-private-key-material-for-legacy-derivation';

const mk = (over: Record<string, unknown> = {}) =>
  new PushCryptoService({
    pushEncryptionKey: ENC,
    vapid: { privateKey: VAPID_PRIV },
    ...over,
  } as any);

describe('PushCryptoService versioning', () => {
  it('writes v2 and reads it back', () => {
    const c = mk();
    const blob = c.encrypt('https://fcm.googleapis.com/secret');
    expect(cipherVersion(blob)).toBe('v2');
    expect(blob).not.toContain('secret');
    expect(c.decrypt(blob)).toBe('https://fcm.googleapis.com/secret');
  });

  it('still reads legacy v1 rows (VAPID-derived key), so nothing breaks on upgrade', () => {
    const legacy = encryptV1ForTests(
      'legacy-endpoint',
      deriveLegacyKey(VAPID_PRIV),
    );
    expect(cipherVersion(legacy)).toBe('v1');
    expect(mk().decrypt(legacy)).toBe('legacy-endpoint');
  });

  it('never WRITES v1', () => {
    expect(cipherVersion(mk().encrypt('x'))).toBe('v2');
  });

  it('v2 does not depend on the VAPID key: rotating VAPID leaves v2 rows readable', () => {
    const blob = mk().encrypt('stable');
    expect(
      mk({ vapid: { privateKey: 'a-completely-different-vapid-key' } }).decrypt(
        blob,
      ),
    ).toBe('stable');
  });

  it('rotating VAPID DOES make un-migrated v1 rows unreadable (hence the re-encrypt script)', () => {
    const legacy = encryptV1ForTests('legacy', deriveLegacyKey(VAPID_PRIV));
    expect(() =>
      mk({ vapid: { privateKey: 'rotated-vapid-key' } }).decrypt(legacy),
    ).toThrow();
  });

  it('rejects tampered ciphertext and the wrong encryption key', () => {
    const blob = mk().encrypt('x');
    const parts = blob.split('.');
    parts[3] = Buffer.from('tampered').toString('base64url');
    expect(() => mk().decrypt(parts.join('.'))).toThrow();
    expect(() =>
      mk({ pushEncryptionKey: 'z'.repeat(48) }).decrypt(blob),
    ).toThrow();
  });

  it('cannot encrypt without PUSH_ENCRYPTION_KEY (no silent fallback to the VAPID key)', () => {
    const c = mk({ pushEncryptionKey: undefined });
    expect(c.canEncrypt).toBe(false);
    expect(() => c.encrypt('x')).toThrow(/PUSH_ENCRYPTION_KEY/);
  });
});

describe('decryption circuit breaker', () => {
  beforeEach(() =>
    jest.useFakeTimers({ now: new Date('2026-06-01T12:00:00Z') }),
  );
  afterEach(() => jest.useRealTimers());

  it('one-off failures only log; they do not trip', () => {
    const c = mk();
    const err = jest
      .spyOn((c as any).logger, 'error')
      .mockImplementation(() => undefined);
    c.recordDecryptFailure('bad tag');
    expect(c.tripped).toBe(false);
    expect(String(err.mock.calls[0][0])).toMatch(/NOT revoked/);
  });

  it('trips after 10 failures within 5 minutes, with an ALERT that says nothing was revoked', () => {
    const c = mk();
    const err = jest
      .spyOn((c as any).logger, 'error')
      .mockImplementation(() => undefined);
    for (let i = 0; i < 10; i++) c.recordDecryptFailure('bad tag');
    expect(c.tripped).toBe(true);
    expect(
      err.mock.calls.some((a) =>
        /ALERT.*PAUSED.*NO subscriptions were revoked/s.test(String(a[0])),
      ),
    ).toBe(true);
  });

  it('failures spread over more than the window do not trip', () => {
    const c = mk();
    jest.spyOn((c as any).logger, 'error').mockImplementation(() => undefined);
    for (let i = 0; i < 9; i++) {
      c.recordDecryptFailure('x');
      jest.advanceTimersByTime(60_000);
    }
    c.recordDecryptFailure('x');
    expect(c.tripped).toBe(false);
  });

  it('closes by itself after the cool-down', () => {
    const c = mk();
    jest.spyOn((c as any).logger, 'error').mockImplementation(() => undefined);
    jest.spyOn((c as any).logger, 'warn').mockImplementation(() => undefined);
    for (let i = 0; i < 10; i++) c.recordDecryptFailure('x');
    expect(c.tripped).toBe(true);
    jest.advanceTimersByTime(10 * 60_000 + 1);
    expect(c.tripped).toBe(false);
  });
});

describe('re-encrypt script core', () => {
  const keys = {
    current: deriveCurrentKey(ENC),
    legacy: deriveLegacyKey(VAPID_PRIV),
  };

  function fakeDb(rows: Array<Record<string, string>>) {
    const updates: unknown[][] = [];
    const log: string[] = [];
    return {
      rows,
      updates,
      log,
      query: jest.fn(async (sql: string, params: unknown[] = []) => {
        log.push(sql.trim().split(/\s+/)[0]);
        if (/^SELECT/i.test(sql.trim())) {
          const after = String(params[0]);
          return {
            rows: rows
              .filter((r) => r.id > after)
              .sort((a, b) => (a.id < b.id ? -1 : 1)),
          };
        }
        if (/^UPDATE/i.test(sql.trim())) {
          // Honour the compare-and-swap guard like Postgres would.
          const r = rows.find((x) => x.id === params[0])!;
          if (
            r.endpointEnc !== params[4] ||
            r.p256dhEnc !== params[5] ||
            r.authEnc !== params[6]
          ) {
            return { rows: [], rowCount: 0 };
          }
          updates.push(params);
          [r.endpointEnc, r.p256dhEnc, r.authEnc] = [
            params[1],
            params[2],
            params[3],
          ] as string[];
          return { rows: [], rowCount: 1 };
        }
        return { rows: [] };
      }),
    } as any;
  }

  const v1Row = (id: string) => ({
    id,
    endpointEnc: encryptV1ForTests('ep-' + id, keys.legacy),
    p256dhEnc: encryptV1ForTests('p-' + id, keys.legacy),
    authEnc: encryptV1ForTests('a-' + id, keys.legacy),
  });

  it('dry run reports but changes nothing', async () => {
    const db = fakeDb([v1Row('00000000-0000-0000-0000-000000000001')]);
    const r = await reencryptAll(db, keys, false);
    expect(r).toMatchObject({ scanned: 1, upgraded: 1, undecryptable: 0 });
    expect(db.updates).toHaveLength(0);
    expect(db.log).not.toContain('BEGIN');
  });

  it('apply upgrades v1 to v2, preserves plaintext, in a transaction', async () => {
    const id = '00000000-0000-0000-0000-000000000002';
    const db = fakeDb([v1Row(id)]);
    const r = await reencryptAll(db, keys, true);
    expect(r.upgraded).toBe(1);
    const row = db.rows[0];
    expect(cipherVersion(row.endpointEnc)).toBe('v2');
    expect(decrypt(row.endpointEnc, { current: keys.current })).toBe(
      'ep-' + id,
    );
    expect(db.log).toContain('BEGIN');
    expect(db.log).toContain('COMMIT');
  });

  it('compare-and-swap: a row re-subscribed between read and write is skipped, not overwritten', async () => {
    const id = '00000000-0000-0000-0000-000000000005';
    const db = fakeDb([v1Row(id)]);
    const fresh = {
      endpointEnc: 'v2.fresh-endpoint',
      p256dhEnc: 'v2.fresh-p256dh',
      authEnc: 'v2.fresh-auth',
    };
    // Simulate the user re-subscribing right after our SELECT returned.
    const original = db.query.getMockImplementation()!;
    db.query.mockImplementation(async (sql: string, params: unknown[]) => {
      const res = await original(sql, params);
      if (/^SELECT/i.test(sql.trim())) {
        const snapshot = { rows: res.rows.map((r: any) => ({ ...r })) };
        Object.assign(db.rows[0], fresh);
        return snapshot;
      }
      return res;
    });
    const r = await reencryptAll(db, keys, true);
    expect(r).toMatchObject({ upgraded: 0, changedSinceRead: 1 });
    expect(db.updates).toHaveLength(0);
    expect(db.rows[0]).toMatchObject(fresh); // the newer values survive
  });

  it('is idempotent: a second run finds nothing to do', async () => {
    const db = fakeDb([v1Row('00000000-0000-0000-0000-000000000003')]);
    await reencryptAll(db, keys, true);
    const again = await reencryptAll(db, keys, true);
    expect(again).toMatchObject({ upgraded: 0, alreadyV2: 1 });
  });

  it('leaves undecryptable rows untouched and counts them (never deletes or revokes)', async () => {
    const bad = {
      id: '00000000-0000-0000-0000-000000000004',
      endpointEnc: 'v1.aa.bb.cc',
      p256dhEnc: 'v1.aa.bb.cc',
      authEnc: 'v1.aa.bb.cc',
    };
    const db = fakeDb([bad]);
    const r = await reencryptAll(db, keys, true);
    expect(r).toMatchObject({ upgraded: 0, undecryptable: 1 });
    expect(db.rows[0].endpointEnc).toBe('v1.aa.bb.cc');
  });

  it('refuses to run without the new key', async () => {
    await expect(
      reencryptAll(fakeDb([]), { legacy: keys.legacy }, true),
    ).rejects.toThrow(/PUSH_ENCRYPTION_KEY/);
  });
});
