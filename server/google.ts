import { config } from './config';

/** Sign-in with Google for staff accounts. Enabled when both GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are set. */
export const googleEnabled = () => !!(config.googleClientId && config.googleClientSecret);

export interface GoogleProfile { email: string; email_verified: boolean; name: string }

export function googleAuthUrl(redirectUri: string, state: string, nonce: string): string {
  const q = new URLSearchParams({
    client_id: config.googleClientId, redirect_uri: redirectUri, response_type: 'code',
    scope: 'openid email profile', state, nonce, prompt: 'select_account',
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${q}`;
}

export const google = {
  /**
   * Exchanges the authorization code for the signed-in person's profile. Replaceable in tests.
   * The ID token comes straight from Google's token endpoint over TLS, so its claims are trusted
   * without checking the signature again; audience, issuer, expiry and nonce are still checked.
   */
  async exchange(code: string, redirectUri: string, nonce: string): Promise<GoogleProfile> {
    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code, client_id: config.googleClientId, client_secret: config.googleClientSecret,
        redirect_uri: redirectUri, grant_type: 'authorization_code',
      }),
      signal: AbortSignal.timeout(10_000),
    });
    const data = (await res.json().catch(() => ({}))) as { id_token?: string; error?: string; error_description?: string };
    if (!res.ok || !data.id_token) throw new Error(`google token exchange failed: ${data.error ?? res.status} ${data.error_description ?? ''}`.trim());
    const claims = JSON.parse(Buffer.from(data.id_token.split('.')[1] ?? '', 'base64url').toString('utf8')) as Record<string, unknown>;
    const issuerOk = claims.iss === 'https://accounts.google.com' || claims.iss === 'accounts.google.com';
    if (!issuerOk || claims.aud !== config.googleClientId || Number(claims.exp) * 1000 < Date.now() || claims.nonce !== nonce) {
      throw new Error('google id token did not pass validation');
    }
    return {
      email: String(claims.email ?? '').toLowerCase(),
      email_verified: claims.email_verified === true || claims.email_verified === 'true',
      name: String(claims.name ?? ''),
    };
  },
};
