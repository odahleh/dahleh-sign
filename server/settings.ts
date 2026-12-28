import { db, j } from './db';
import { openSecret, randomToken, sealSecret } from './crypto';
import type { Locale } from '../shared/types';

export interface SmtpSettings { host: string; port: number; secure: boolean; user: string; pass: string; from: string }
export interface Settings {
  org_name: string;
  default_locale: Locale;
  country_code: string;
  timezone: string;
  webhook_url: string;
  /** Address shown on the public privacy policy page for questions and requests. */
  contact_email: string;
  /** Optional text that replaces the built-in privacy policy. */
  privacy_text: string;
  smtp: SmtpSettings | null;
}

const DEFAULTS: Settings = {
  org_name: 'Dahleh-Sign',
  default_locale: 'en',
  country_code: '972',
  timezone: 'Asia/Jerusalem',
  webhook_url: '',
  contact_email: '',
  privacy_text: '',
  smtp: null,
};

async function getRaw<T>(key: string): Promise<T | undefined> {
  const rows = await db.query('select value from settings where key=$1', [key]);
  return rows[0]?.value as T | undefined;
}

async function setRaw(key: string, value: unknown): Promise<void> {
  await db.query(
    'insert into settings (key, value) values ($1, $2::text::jsonb) on conflict (key) do update set value = excluded.value',
    [key, j(value)],
  );
}

export async function getSettings(): Promise<Settings> {
  const stored = (await getRaw<Partial<Settings> & { smtp?: any }>('app')) ?? {};
  const out: Settings = { ...DEFAULTS, ...stored };
  if (stored.smtp) out.smtp = { ...stored.smtp, pass: stored.smtp.pass ? openSecret(stored.smtp.pass) : '' };
  return out;
}

export async function saveSettings(patch: Partial<Settings>): Promise<Settings> {
  const next = { ...(await getSettings()), ...patch };
  const toStore: any = { ...next };
  if (next.smtp) toStore.smtp = { ...next.smtp, pass: next.smtp.pass ? sealSecret(next.smtp.pass) : '' };
  await setRaw('app', toStore);
  return next;
}

/** Returns a stored secret, generating it on first use. */
export async function getOrCreateSecret(name: string): Promise<string> {
  const existing = await getRaw<string>(`secret:${name}`);
  if (existing) return openSecret(existing);
  const value = randomToken(32);
  await setRaw(`secret:${name}`, sealSecret(value));
  return value;
}

export async function getSealedJson<T>(key: string): Promise<T | undefined> {
  const raw = await getRaw<string>(key);
  return raw ? (JSON.parse(openSecret(raw)) as T) : undefined;
}

export async function setSealedJson(key: string, value: unknown): Promise<void> {
  await setRaw(key, sealSecret(JSON.stringify(value)));
}
