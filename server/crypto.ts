import crypto from 'node:crypto';
import { config } from './config';

export const sha256Hex = (data: string | Uint8Array) => crypto.createHash('sha256').update(data).digest('hex');
export const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url');

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt.toString('base64')}$${hash.toString('base64')}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [scheme, saltB64, hashB64] = stored.split('$');
  if (scheme !== 'scrypt' || !saltB64 || !hashB64) return false;
  const expected = Buffer.from(hashB64, 'base64');
  const actual = crypto.scryptSync(password, Buffer.from(saltB64, 'base64'), expected.length, { N: 16384, r: 8, p: 1 });
  return crypto.timingSafeEqual(expected, actual);
}

export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a), bb = Buffer.from(b);
  return ab.length === bb.length && crypto.timingSafeEqual(ab, bb);
}

export const hmacHex = (key: string, data: string) => crypto.createHmac('sha256', key).update(data).digest('hex');

/** Encrypts a secret for storage. Without APP_SECRET the value is stored as-is (prefixed "plain:"). */
export function sealSecret(plain: string): string {
  if (!config.appSecret) return `plain:${plain}`;
  const key = crypto.createHash('sha256').update(config.appSecret).digest();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return `gcm:${Buffer.concat([iv, cipher.getAuthTag(), enc]).toString('base64')}`;
}

export function openSecret(stored: string): string {
  if (stored.startsWith('plain:')) return stored.slice(6);
  if (!stored.startsWith('gcm:')) return stored;
  if (!config.appSecret) throw new Error('APP_SECRET is required to read encrypted settings');
  const raw = Buffer.from(stored.slice(4), 'base64');
  const key = crypto.createHash('sha256').update(config.appSecret).digest();
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12));
  decipher.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8');
}
