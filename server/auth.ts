import type { NextFunction, Request, Response } from 'express';
import { db } from './db';
import { randomToken, sha256Hex } from './crypto';
import { HttpError } from './http';
import { config } from './config';
import { userForAccessToken } from './oauth';

export interface User { id: string; email: string; name: string; role: string }

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request { user?: User; viaApiKey?: boolean }
  }
}

const COOKIE = 'dahleh_sign_session';
const SESSION_DAYS = 30;

export function readCookie(req: Request, name: string): string | undefined {
  const header = req.headers.cookie;
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return undefined;
}

export async function startSession(req: Request, res: Response, userId: string): Promise<void> {
  const token = randomToken(32);
  const expires = new Date(Date.now() + SESSION_DAYS * 86400e3);
  await db.query('insert into sessions (token_hash, user_id, expires_at) values ($1,$2,$3)', [sha256Hex(token), userId, expires]);
  res.cookie(COOKIE, token, {
    httpOnly: true, sameSite: 'lax', secure: req.secure || config.production && req.protocol === 'https',
    expires, path: '/',
  });
}

export async function endSession(req: Request, res: Response): Promise<void> {
  const token = readCookie(req, COOKIE);
  if (token) await db.query('delete from sessions where token_hash=$1', [sha256Hex(token)]);
  res.clearCookie(COOKIE, { path: '/' });
}

/** The person a bearer credential belongs to: an API key, or an access token of a connected app. */
export async function userForBearer(token: string): Promise<User | null> {
  const rows = await db.query<User & { key_id: string }>(
    'select u.id, u.email, u.name, u.role, k.id as key_id from api_keys k join users u on u.id = k.user_id where k.token_hash=$1',
    [sha256Hex(token)],
  );
  if (!rows[0]) return userForAccessToken(token);
  db.query('update api_keys set last_used_at = now() where id=$1', [rows[0].key_id]).catch(() => {});
  return { id: rows[0].id, email: rows[0].email, name: rows[0].name, role: rows[0].role };
}

/** Resolves the signed-in user from the session cookie or a bearer credential; does not reject. */
export async function loadUser(req: Request, _res: Response, next: NextFunction) {
  const bearer = /^Bearer\s+(\S+)$/i.exec(req.get('authorization') ?? '')?.[1];
  if (bearer) {
    const user = await userForBearer(bearer);
    if (user) { req.user = user; req.viaApiKey = true; }
    return next();
  }
  const token = readCookie(req, COOKIE);
  if (token) {
    const rows = await db.query<User>(
      'select u.id, u.email, u.name, u.role from sessions s join users u on u.id = s.user_id where s.token_hash=$1 and s.expires_at > now()',
      [sha256Hex(token)],
    );
    if (rows[0]) req.user = rows[0];
  }
  next();
}

export function requireAuth(req: Request, _res: Response, next: NextFunction) {
  if (!req.user) throw new HttpError(401, 'unauthorized');
  // Cookie-authenticated writes must carry a custom header, which browsers never add cross-site.
  if (!req.viaApiKey && req.method !== 'GET' && req.method !== 'HEAD' && req.get('x-dahleh-sign') !== '1') {
    throw new HttpError(403, 'csrf');
  }
  next();
}
