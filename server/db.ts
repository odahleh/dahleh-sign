import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import pg from 'pg';
import { config } from './config';

export interface Q {
  query<T = any>(sql: string, params?: unknown[]): Promise<T[]>;
}
export interface Db extends Q {
  tx<T>(fn: (q: Q) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

const SCHEMA = `
create table if not exists users (
  id text primary key,
  email text unique not null,
  name text not null,
  password_hash text not null,
  role text not null default 'admin',
  created_at timestamptz not null default now()
);
create table if not exists sessions (
  token_hash text primary key,
  user_id text not null references users(id) on delete cascade,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
create table if not exists api_keys (
  id text primary key,
  user_id text not null references users(id) on delete cascade,
  name text not null,
  token_hash text unique not null,
  created_at timestamptz not null default now(),
  last_used_at timestamptz
);
create table if not exists oauth_clients (
  id text primary key,
  name text not null default '',
  data text not null,
  created_at timestamptz not null default now()
);
create table if not exists oauth_requests (
  id text primary key,
  client_id text not null references oauth_clients(id) on delete cascade,
  redirect_uri text not null,
  code_challenge text not null,
  state text,
  expires_at timestamptz not null
);
create table if not exists oauth_grants (
  id text primary key,
  client_id text not null references oauth_clients(id) on delete cascade,
  user_id text not null references users(id) on delete cascade,
  client_name text not null default '',
  redirect_host text not null default '',
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  unique (client_id, user_id)
);
create table if not exists oauth_codes (
  code_hash text primary key,
  grant_id text not null references oauth_grants(id) on delete cascade,
  client_id text not null,
  redirect_uri text not null,
  code_challenge text not null,
  expires_at timestamptz not null
);
create table if not exists oauth_tokens (
  token_hash text primary key,
  grant_id text not null references oauth_grants(id) on delete cascade,
  kind text not null,
  expires_at timestamptz not null
);
create index if not exists oauth_tokens_grant on oauth_tokens(grant_id);
create table if not exists settings (
  key text primary key,
  value jsonb not null
);
create table if not exists blobs (
  id text primary key,
  content_type text not null,
  data bytea not null,
  sha256 text not null,
  size integer not null,
  created_at timestamptz not null default now()
);
create table if not exists templates (
  id text primary key,
  name text not null,
  created_by text references users(id) on delete set null,
  blob_id text not null references blobs(id),
  sha256 text not null,
  pages jsonb not null,
  roles jsonb not null,
  fields jsonb not null,
  share_slug text unique not null,
  share_enabled boolean not null default false,
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table if not exists submissions (
  id text primary key,
  template_id text references templates(id) on delete set null,
  name text not null,
  created_by text references users(id) on delete set null,
  status text not null default 'pending',
  signing_order text not null default 'parallel',
  message text,
  locale text not null default 'en',
  source text not null default 'manual',
  blob_id text not null references blobs(id),
  original_sha256 text not null,
  pages jsonb not null,
  roles jsonb not null,
  fields jsonb not null,
  final_blob_id text references blobs(id),
  final_sha256 text,
  expires_at timestamptz,
  completed_at timestamptz,
  voided_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists submissions_created_idx on submissions (created_at desc);
create index if not exists submissions_final_sha_idx on submissions (final_sha256);
create table if not exists submitters (
  id text primary key,
  submission_id text not null references submissions(id) on delete cascade,
  role_id text not null,
  position integer not null default 0,
  name text not null default '',
  email text,
  phone text,
  locale text not null default 'en',
  slug text unique not null,
  status text not null default 'pending',
  auth_method text not null default 'none',
  access_code text,
  require_id boolean not null default false,
  id_number text,
  field_values jsonb not null default '{}'::jsonb,
  failed_attempts integer not null default 0,
  otp_hash text,
  otp_expires_at timestamptz,
  otp_sent_at timestamptz,
  verified_at timestamptz,
  sent_at timestamptz,
  sent_via text,
  opened_at timestamptz,
  consent_at timestamptz,
  completed_at timestamptz,
  declined_at timestamptz,
  decline_reason text,
  ip text,
  user_agent text,
  device_signature jsonb,
  created_at timestamptz not null default now()
);
create index if not exists submitters_submission_idx on submitters (submission_id);
create table if not exists events (
  id bigserial primary key,
  submission_id text not null references submissions(id) on delete cascade,
  submitter_id text,
  type text not null,
  data jsonb not null default '{}'::jsonb,
  ip text,
  user_agent text,
  created_at timestamptz not null default now()
);
create index if not exists events_submission_idx on events (submission_id, id);
`;

async function openPostgres(): Promise<Db> {
  const ssl =
    config.databaseSsl === 'no-verify' ? { rejectUnauthorized: false }
    : config.databaseSsl === 'true' ? true
    : undefined;
  const pool = new pg.Pool({ connectionString: config.databaseUrl, ssl, max: 10 });
  pool.on('error', (e) => console.error('[db] idle client error', e.message));
  try { await pool.query(SCHEMA); } catch (err) { await pool.end().catch(() => {}); throw err; }
  return {
    async query(sql, params) { return (await pool.query(sql, params as any[])).rows; },
    async tx(fn) {
      const client = await pool.connect();
      try {
        await client.query('begin');
        const out = await fn({ async query(sql, params) { return (await client.query(sql, params as any[])).rows; } });
        await client.query('commit');
        return out;
      } catch (e) {
        await client.query('rollback').catch(() => {});
        throw e;
      } finally {
        client.release();
      }
    },
    close: () => pool.end(),
  };
}

async function openEmbedded(dir: string | undefined): Promise<Db> {
  const { PGlite } = await import('@electric-sql/pglite');
  if (dir) fs.mkdirSync(dir, { recursive: true });
  const lite = new PGlite(dir);
  await lite.exec(SCHEMA);
  return {
    async query(sql, params) { return (await lite.query(sql, params as any[])).rows as any[]; },
    tx(fn) {
      return lite.transaction((t) =>
        fn({ async query(sql, params) { return (await t.query(sql, params as any[])).rows as any[]; } }),
      ) as Promise<any>;
    },
    close: () => lite.close(),
  };
}

export let db: Db;

export async function initDb(opts: { memory?: boolean } = {}): Promise<Db> {
  if (config.databaseUrl && !opts.memory) {
    // The database may come up a moment after the app on a fresh deploy, so try a few times.
    for (let attempt = 1; ; attempt++) {
      try { db = await openPostgres(); break; } catch (err) {
        if (attempt >= 6) throw err;
        console.warn(`[db] connection failed (${(err as Error).message}); retrying in ${attempt * 2}s`);
        await new Promise((r) => setTimeout(r, attempt * 2000));
      }
    }
    console.log('[db] connected to Postgres');
  } else {
    // A hosted container without a mounted disk loses its files on every deploy. Refuse to keep documents there.
    const railwayNoDisk = !!process.env.RAILWAY_PROJECT_ID && !process.env.RAILWAY_VOLUME_MOUNT_PATH;
    if (!opts.memory && railwayNoDisk) {
      throw new Error('DATABASE_URL is not set. On Railway add a PostgreSQL database to the project and set the variable DATABASE_URL on this service to ${{NAME.DATABASE_URL}}, where NAME is the name of the database service.');
    }
    const dir = opts.memory ? undefined : path.join(config.dataDir, 'pg');
    db = await openEmbedded(dir);
    if (!opts.memory) console.log(`[db] embedded Postgres at ${dir} (set DATABASE_URL for production)`);
  }
  return db;
}

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
export function randomId(len = 14): string {
  const bytes = crypto.randomBytes(len);
  let out = '';
  for (let i = 0; i < len; i++) out += ALPHABET[bytes[i] % ALPHABET.length];
  return out;
}

/** JSON columns are always written as text and cast, which behaves identically on pg and PGlite. */
export const j = (v: unknown) => JSON.stringify(v);

export async function putBlob(q: Q, data: Uint8Array, contentType: string): Promise<{ id: string; sha256: string }> {
  const id = randomId(20);
  const buf = Buffer.from(data);
  const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
  await q.query('insert into blobs (id, content_type, data, sha256, size) values ($1,$2,$3,$4,$5)', [id, contentType, buf, sha256, buf.length]);
  return { id, sha256 };
}

export async function getBlob(id: string): Promise<{ data: Buffer; content_type: string; sha256: string } | null> {
  const rows = await db.query('select data, content_type, sha256 from blobs where id=$1', [id]);
  if (!rows[0]) return null;
  return { data: Buffer.from(rows[0].data), content_type: rows[0].content_type, sha256: rows[0].sha256 };
}
