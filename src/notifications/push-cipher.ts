import {
  createCipheriv,
  createDecipheriv,
  createHash,
  hkdfSync,
  randomBytes,
} from 'crypto';

/**
 * Versioned AES-256-GCM for push-subscription secrets at rest.
 *
 * Format: `<version>.<iv>.<tag>.<ciphertext>` (base64url).
 *  - `v2` (current): key derived from the dedicated PUSH_ENCRYPTION_KEY.
 *  - `v1` (legacy, read-only): key derived from VAPID_PRIVATE_KEY. Existing
 *    rows written before PUSH_ENCRYPTION_KEY existed stay readable as long as
 *    the VAPID private key is still configured; `push:reencrypt` upgrades them.
 *
 * Pure functions (no Nest, no config) so the re-encrypt script and the
 * service share exactly one implementation.
 */
export type CipherVersion = 'v1' | 'v2';

export interface CipherKeys {
  /** Key for new writes and for `v2` rows. */
  current?: Buffer;
  /** Legacy VAPID-derived key, used only to read `v1` rows. */
  legacy?: Buffer;
}

export function deriveCurrentKey(pushEncryptionKey: string): Buffer {
  return Buffer.from(
    hkdfSync(
      'sha256',
      Buffer.from(pushEncryptionKey, 'utf8'),
      Buffer.from('push-subscription-salt-v2'),
      Buffer.from('push-subscription-encryption-v2'),
      32,
    ),
  );
}

/** The original (v1) derivation: HKDF over the VAPID private key. */
export function deriveLegacyKey(vapidPrivateKey: string): Buffer {
  return Buffer.from(
    hkdfSync(
      'sha256',
      Buffer.from(vapidPrivateKey, 'utf8'),
      Buffer.from('push-subscription-salt-v1'),
      Buffer.from('push-subscription-encryption'),
      32,
    ),
  );
}

export function encryptV2(plain: string, key: Buffer): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return [
    'v2',
    iv.toString('base64url'),
    cipher.getAuthTag().toString('base64url'),
    ct.toString('base64url'),
  ].join('.');
}

export function cipherVersion(blob: string): string {
  return blob.split('.')[0] ?? '';
}

/** @throws on tampering, wrong key, or an unsupported/unavailable version. */
export function decrypt(blob: string, keys: CipherKeys): string {
  const [v, iv, tag, ct] = blob.split('.');
  if (!v || !iv || !tag || !ct) throw new Error('Malformed ciphertext');

  const key = v === 'v2' ? keys.current : v === 'v1' ? keys.legacy : undefined;
  if (!key) throw new Error(`No key available for ciphertext version ${v}`);

  const decipher = createDecipheriv(
    'aes-256-gcm',
    key,
    Buffer.from(iv, 'base64url'),
  );
  decipher.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([
    decipher.update(Buffer.from(ct, 'base64url')),
    decipher.final(),
  ]).toString('utf8');
}

/** Legacy-format encrypt, kept ONLY so tests can create v1 fixtures. */
export function encryptV1ForTests(plain: string, key: Buffer): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return [
    'v1',
    iv.toString('base64url'),
    cipher.getAuthTag().toString('base64url'),
    ct.toString('base64url'),
  ].join('.');
}

export function hashEndpoint(endpoint: string): string {
  return createHash('sha256').update(endpoint, 'utf8').digest('hex');
}
