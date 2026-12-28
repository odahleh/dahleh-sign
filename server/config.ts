import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
// Works both from source (server/) and from the bundle (dist/).
export const ROOT = path.resolve(here, '..');

const env = process.env;

export const config = {
  port: Number(env.PORT ?? 3000),
  production: env.NODE_ENV === 'production',
  /** Public origin used in signing links, e.g. https://sign.example.com. Falls back to the address the
   *  hosting platform assigned (Railway, Render), then to the request host. */
  baseUrl: (env.BASE_URL || (env.RAILWAY_PUBLIC_DOMAIN ? `https://${env.RAILWAY_PUBLIC_DOMAIN}` : '') || env.RENDER_EXTERNAL_URL || '').replace(/\/+$/, ''),
  /** Postgres connection string. When unset an embedded Postgres (PGlite) stores data under DATA_DIR. */
  databaseUrl: env.DATABASE_URL ?? '',
  databaseSsl: env.DATABASE_SSL ?? '',
  dataDir: path.resolve(env.DATA_DIR ?? path.join(ROOT, 'data')),
  /** Encrypts secrets at rest (SMTP password, sealing key). Strongly recommended in production. */
  appSecret: env.APP_SECRET ?? '',
  /** Number of reverse proxies in front of the app; needed for correct client IPs in the audit trail. */
  trustProxy: env.TRUST_PROXY ?? (env.NODE_ENV === 'production' ? '1' : ''),
  smtpUrl: env.SMTP_URL ?? '',
  smtpFrom: env.SMTP_FROM ?? '',
  maxUploadMb: Number(env.MAX_UPLOAD_MB ?? 25),
  /** Optional Google sign-in for staff accounts (OAuth client of type "Web application"). */
  googleClientId: env.GOOGLE_CLIENT_ID ?? '',
  googleClientSecret: env.GOOGLE_CLIENT_SECRET ?? '',
};
