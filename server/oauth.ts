import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { mcpAuthRouter } from '@modelcontextprotocol/sdk/server/auth/router.js';
import type { AuthorizationParams, OAuthServerProvider } from '@modelcontextprotocol/sdk/server/auth/provider.js';
import type { OAuthClientInformationFull, OAuthTokenRevocationRequest, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js';
import { InvalidClientMetadataError, InvalidGrantError, InvalidTokenError, TooManyRequestsError } from '@modelcontextprotocol/sdk/server/auth/errors.js';
import { db, randomId } from './db';
import { openSecret, randomToken, sealSecret, sha256Hex } from './crypto';
import { HttpError, baseUrlOf, clientIp, notFound, rateLimit } from './http';

/**
 * Sign-in for AI apps (OAuth 2.1 with PKCE and dynamic client registration, as the MCP
 * authorization specification describes). An app such as Claude is pointed at /mcp, registers
 * itself, and sends the person here to approve the connection while signed in to their account.
 * The protocol endpoints come from the official MCP library; this file stores the data and
 * decides who may connect.
 *
 * Tables: oauth_clients (apps that registered), oauth_requests (approval screens waiting for an
 * answer), oauth_grants (approved connections, one per app and person), oauth_codes and
 * oauth_tokens (short-lived credentials of a grant; only their hashes are stored).
 */

const SCOPE = 'documents';
const ACCESS_TOKEN_SECONDS = 60 * 60;
const REFRESH_TOKEN_DAYS = 90;
const CODE_SECONDS = 5 * 60;
const REQUEST_MINUTES = 15;
const MAX_CLIENTS = 2000;

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

/** Where an app may send the person back to: a secure web address, or the person's own computer. */
export function isSafeRedirect(uri: string): boolean {
  try {
    const u = new URL(uri);
    return u.protocol === 'https:' || (u.protocol === 'http:' && LOOPBACK.has(u.hostname));
  } catch { return false; }
}

const after = (seconds: number) => new Date(Date.now() + seconds * 1000);

async function issueTokens(grantId: string): Promise<OAuthTokens> {
  const access = `dsa_${randomToken(32)}`, refresh = `dsr_${randomToken(32)}`;
  await db.query('delete from oauth_tokens where grant_id=$1 and expires_at < now()', [grantId]);
  await db.query(
    "insert into oauth_tokens (token_hash, grant_id, kind, expires_at) values ($1,$2,'access',$3), ($4,$2,'refresh',$5)",
    [sha256Hex(access), grantId, after(ACCESS_TOKEN_SECONDS), sha256Hex(refresh), after(REFRESH_TOKEN_DAYS * 86400)],
  );
  return { access_token: access, token_type: 'Bearer', expires_in: ACCESS_TOKEN_SECONDS, refresh_token: refresh, scope: SCOPE };
}

const provider: OAuthServerProvider = {
  clientsStore: {
    async getClient(id) {
      const rows = await db.query('select data from oauth_clients where id=$1', [id]);
      return rows[0] ? (JSON.parse(openSecret(rows[0].data)) as OAuthClientInformationFull) : undefined;
    },
    async registerClient(metadata) {
      const client = metadata as OAuthClientInformationFull;
      if (!client.redirect_uris?.length || client.redirect_uris.length > 10 || !client.redirect_uris.every(isSafeRedirect)) {
        throw new InvalidClientMetadataError('redirect_uris must be https addresses, or http addresses on localhost');
      }
      // Anyone can register, so registrations nobody approved are cleared out and the total is capped.
      await db.query("delete from oauth_clients c where c.created_at < now() - interval '30 days' and not exists (select 1 from oauth_grants g where g.client_id = c.id)");
      if ((await db.query('select count(*)::int as n from oauth_clients'))[0].n >= MAX_CLIENTS) throw new TooManyRequestsError('Too many registered applications');
      await db.query('insert into oauth_clients (id, name, data) values ($1,$2,$3)', [client.client_id, String(client.client_name ?? '').slice(0, 80), sealSecret(JSON.stringify(client))]);
      return client;
    },
  },

  /** The request is valid: park it and show the approval screen, which needs a signed-in person. */
  async authorize(client: OAuthClientInformationFull, params: AuthorizationParams, res: Response) {
    const id = randomToken(24);
    await db.query('delete from oauth_requests where expires_at < now()');
    await db.query(
      'insert into oauth_requests (id, client_id, redirect_uri, code_challenge, state, expires_at) values ($1,$2,$3,$4,$5,$6)',
      [id, client.client_id, params.redirectUri, params.codeChallenge, params.state ?? null, after(REQUEST_MINUTES * 60)],
    );
    res.redirect(`/connect?request=${id}`);
  },

  async challengeForAuthorizationCode(client, code) {
    const rows = await db.query('select code_challenge from oauth_codes where code_hash=$1 and client_id=$2 and expires_at > now()', [sha256Hex(code), client.client_id]);
    if (!rows[0]) throw new InvalidGrantError('The authorization code is not valid or has expired');
    return rows[0].code_challenge;
  },

  async exchangeAuthorizationCode(client, code, _verifier, redirectUri) {
    // Deleting and reading in one statement makes each code usable exactly once.
    const rows = await db.query('delete from oauth_codes where code_hash=$1 and client_id=$2 returning grant_id, redirect_uri, expires_at', [sha256Hex(code), client.client_id]);
    if (!rows[0] || new Date(rows[0].expires_at).getTime() < Date.now()) throw new InvalidGrantError('The authorization code is not valid or has expired');
    if (redirectUri && redirectUri !== rows[0].redirect_uri) throw new InvalidGrantError('redirect_uri does not match the authorization request');
    return issueTokens(rows[0].grant_id);
  },

  async exchangeRefreshToken(client, refreshToken) {
    // A refresh token is replaced every time it is used.
    const rows = await db.query(
      "delete from oauth_tokens where token_hash=$1 and kind='refresh' and grant_id in (select id from oauth_grants where client_id=$2) returning grant_id, expires_at",
      [sha256Hex(refreshToken), client.client_id],
    );
    if (!rows[0] || new Date(rows[0].expires_at).getTime() < Date.now()) throw new InvalidGrantError('The refresh token is not valid or has expired');
    return issueTokens(rows[0].grant_id);
  },

  async verifyAccessToken(token) {
    const rows = await db.query(
      "select g.client_id, g.user_id, t.expires_at from oauth_tokens t join oauth_grants g on g.id = t.grant_id where t.token_hash=$1 and t.kind='access' and t.expires_at > now()",
      [sha256Hex(token)],
    );
    if (!rows[0]) throw new InvalidTokenError('The access token is not valid or has expired');
    return { token, clientId: rows[0].client_id, scopes: [SCOPE], expiresAt: Math.floor(new Date(rows[0].expires_at).getTime() / 1000), extra: { userId: rows[0].user_id } };
  },

  /** An app that hands back either of its tokens is disconnecting, so the whole connection goes. */
  async revokeToken(client: OAuthClientInformationFull, request: OAuthTokenRevocationRequest) {
    await db.query('delete from oauth_grants where client_id=$1 and id in (select grant_id from oauth_tokens where token_hash=$2)', [client.client_id, sha256Hex(request.token)]);
  },
};

/** The person behind an access token issued here, or null. */
export async function userForAccessToken(token: string): Promise<{ id: string; email: string; name: string; role: string } | null> {
  if (!token.startsWith('dsa_')) return null;
  const rows = await db.query(
    "select u.id, u.email, u.name, u.role, g.id as grant_id from oauth_tokens t join oauth_grants g on g.id = t.grant_id join users u on u.id = g.user_id where t.token_hash=$1 and t.kind='access' and t.expires_at > now()",
    [sha256Hex(token)],
  );
  if (!rows[0]) return null;
  db.query('update oauth_grants set last_used_at = now() where id=$1', [rows[0].grant_id]).catch(() => {});
  return { id: rows[0].id, email: rows[0].email, name: rows[0].name, role: rows[0].role };
}

// ---------- the approval screen ----------

async function pendingRequest(id: string) {
  const rows = /^[A-Za-z0-9_-]{16,64}$/.test(id)
    ? await db.query('select r.*, c.name as client_name from oauth_requests r join oauth_clients c on c.id = r.client_id where r.id=$1 and r.expires_at > now()', [id])
    : [];
  if (!rows[0]) throw notFound();
  return rows[0] as { id: string; client_id: string; client_name: string; redirect_uri: string; code_challenge: string; state: string | null };
}

function backTo(redirectUri: string, params: Record<string, string | null>): string {
  if (!isSafeRedirect(redirectUri)) throw new HttpError(400, 'invalid_input');
  const url = new URL(redirectUri);
  for (const [k, v] of Object.entries(params)) if (v != null) url.searchParams.set(k, v);
  return url.href;
}

const hostOf = (uri: string) => { const u = new URL(uri); return LOOPBACK.has(u.hostname) ? 'localhost' : u.host; };

/** What the approval screen shows: the name the app gave itself and, more telling, where the person is sent next. */
export async function describeRequest(id: string) {
  const r = await pendingRequest(id);
  return { client_name: r.client_name, redirect_host: hostOf(r.redirect_uri), local: hostOf(r.redirect_uri) === 'localhost' };
}

/** The signed-in person allows the connection: returns the address that takes them back to the app. */
export async function approveRequest(id: string, userId: string): Promise<string> {
  const r = await pendingRequest(id);
  const code = randomToken(32);
  await db.tx(async (q) => {
    if (!(await q.query('delete from oauth_requests where id=$1 returning id', [id])).length) throw notFound();
    let grantId = (await q.query('select id from oauth_grants where client_id=$1 and user_id=$2', [r.client_id, userId]))[0]?.id as string | undefined;
    if (!grantId) {
      grantId = randomId();
      await q.query('insert into oauth_grants (id, client_id, user_id, client_name, redirect_host) values ($1,$2,$3,$4,$5)', [grantId, r.client_id, userId, r.client_name, hostOf(r.redirect_uri)]);
    }
    await q.query('insert into oauth_codes (code_hash, grant_id, client_id, redirect_uri, code_challenge, expires_at) values ($1,$2,$3,$4,$5,$6)',
      [sha256Hex(code), grantId, r.client_id, r.redirect_uri, r.code_challenge, after(CODE_SECONDS)]);
  });
  return backTo(r.redirect_uri, { code, state: r.state });
}

export async function denyRequest(id: string): Promise<string> {
  const r = await pendingRequest(id);
  await db.query('delete from oauth_requests where id=$1', [id]);
  return backTo(r.redirect_uri, { error: 'access_denied', state: r.state });
}

export const listConnections = (userId: string) =>
  db.query('select id, client_name, redirect_host, created_at, last_used_at from oauth_grants where user_id=$1 order by created_at', [userId]);

export async function removeConnection(id: string, userId: string): Promise<void> {
  if (!(await db.query('delete from oauth_grants where id=$1 and user_id=$2 returning id', [id, userId])).length) throw notFound();
}

// ---------- endpoints ----------

export const resourceMetadataUrl = (base: string) => `${base}/.well-known/oauth-protected-resource/mcp`;

/** The library's router needs the site's own address, which is only known per request when BASE_URL is not set. */
let cached: { base: string; handler: RequestHandler } | null = null;
function routerFor(base: string): RequestHandler | null {
  if (cached?.base === base) return cached.handler;
  try {
    const handler = mcpAuthRouter({
      provider,
      issuerUrl: new URL(base),
      resourceServerUrl: new URL(`${base}/mcp`),
      resourceName: 'Dahleh-Sign',
      scopesSupported: [SCOPE],
      serviceDocumentationUrl: new URL(`${base}/llms.txt`),
      // Rate limits are applied below with the app's own limiter, which already knows the real client address.
      authorizationOptions: { rateLimit: false },
      tokenOptions: { rateLimit: false },
      revocationOptions: { rateLimit: false },
      clientRegistrationOptions: { rateLimit: false, clientSecretExpirySeconds: 0 },
    });
    cached = { base, handler };
    return handler;
  } catch {
    return null; // not reachable over https, so sign-in for apps is unavailable
  }
}

const LIMITS: Record<string, [number, number]> = {
  '/register': [20, 60 * 60e3], '/authorize': [60, 15 * 60e3], '/token': [300, 15 * 60e3], '/revoke': [60, 15 * 60e3],
};

export function oauthEndpoints(req: Request, res: Response, next: NextFunction) {
  const path = req.path.replace(/\/$/, '');
  const wellKnown = path.startsWith('/.well-known/');
  if (!wellKnown && !(path in LIMITS)) return next();
  const base = baseUrlOf(req);
  const handler = routerFor(base);
  if (!handler) { res.status(404).json({ error: 'not_found' }); return; }
  if (path in LIMITS) rateLimit(`oauth:${path}:${clientIp(req)}`, ...LIMITS[path]);
  // Some apps look for the description of /mcp at the site root as well.
  if (path === '/.well-known/oauth-protected-resource') { req.url = '/.well-known/oauth-protected-resource/mcp'; }
  handler(req, res, (err?: unknown) => {
    if (err) return next(err);
    // Unknown discovery documents must be a clear "no", not the web app's page.
    if (wellKnown) { res.status(404).json({ error: 'not_found' }); return; }
    next();
  });
}
