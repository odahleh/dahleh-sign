import { Router, type Request } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { FIELD_TYPES, LOCALES, type Field, type Role } from '../../shared/types';
import { isValidEmail } from '../../shared/util';
import { config } from '../config';
import { db, getBlob, j, putBlob, randomId } from '../db';
import { hashPassword, randomToken, safeEqual, sha256Hex, verifyPassword } from '../crypto';
import { endSession, readCookie, requireAuth, startSession } from '../auth';
import { google, googleAuthUrl, googleEnabled } from '../google';
import { approveRequest, denyRequest, describeRequest, listConnections, removeConnection } from '../oauth';
import { HttpError, bad, baseUrlOf, clientIp, notFound, parse, rateLimit } from '../http';
import { PdfError, imageToPdf, normalizePdf } from '../pdf/render';
import { getSealInfo, regenerateSeal, uploadSeal } from '../pdf/seal';
import { getOrCreateSecret, getSettings, saveSettings } from '../settings';
import { emailConfigured, fireWebhook, sendMail, shareInfo } from '../notify';
import {
  MAX_CODE_ATTEMPTS, createSubmission, currentPdf, emailInvite, expireOverdue, finalizeSubmission, loadSubmission, logEvent, markSent,
  type SubmissionRow, type SubmitterRow,
} from '../core';

export const admin = Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: config.maxUploadMb * 1024 * 1024, files: 1 } });

const localeSchema = z.enum(LOCALES as [string, ...string[]]) as z.ZodType<'en' | 'he' | 'ar'>;
const email = z.string().trim().toLowerCase().max(200).refine(isValidEmail, 'invalid email');
const password = z.string().min(8, 'must have at least 8 characters').max(200);

async function userCount(): Promise<number> {
  return (await db.query('select count(*)::int as n from users'))[0].n;
}

// ---------- session ----------

admin.get('/bootstrap', async (req, res) => {
  const settings = await getSettings();
  res.json({
    needs_setup: (await userCount()) === 0,
    user: req.user ? { ...req.user, has_password: (await db.query('select password_hash from users where id=$1', [req.user.id]))[0]?.password_hash !== '' } : null,
    google_enabled: googleEnabled(),
    org_name: settings.org_name,
    default_locale: settings.default_locale,
    country_code: settings.country_code,
    email_enabled: emailConfigured(settings),
  });
});

admin.post('/setup', async (req, res) => {
  const body = parse(z.object({ name: z.string().trim().min(1).max(120), email, password, org_name: z.string().trim().min(1).max(80), locale: localeSchema.optional() }), req.body);
  // Only the very first account can be created without signing in.
  const id = randomId();
  const created = await db.tx(async (q) => {
    if ((await q.query('select count(*)::int as n from users'))[0].n > 0) return false;
    await q.query('insert into users (id, email, name, password_hash) values ($1,$2,$3,$4)', [id, body.email, body.name, hashPassword(body.password)]);
    return true;
  });
  if (!created) throw new HttpError(409, 'already_set_up');
  await saveSettings({ org_name: body.org_name, ...(body.locale ? { default_locale: body.locale } : {}) });
  await startSession(req, res, id);
  res.json({ ok: true });
});

admin.post('/login', async (req, res) => {
  const body = parse(z.object({ email, password: z.string().max(200) }), req.body);
  rateLimit(`login:${clientIp(req)}`, 20, 15 * 60e3);
  rateLimit(`login:${body.email}`, 10, 15 * 60e3);
  const user = (await db.query('select id, password_hash from users where email=$1', [body.email]))[0];
  if (!user || !verifyPassword(body.password, user.password_hash)) throw new HttpError(401, 'bad_credentials');
  await startSession(req, res, user.id);
  res.json({ ok: true });
});

// ---------- Google sign-in ----------
// Only people who already have an account can sign in this way, matched by their verified Google
// address. The single exception is the very first account, which can also be created with Google.

const OAUTH_COOKIE = 'dahleh_sign_oauth';
const REQUEST_ID = /^[A-Za-z0-9_-]{16,64}$/;
const oauthCookie = (req: Request) => ({ httpOnly: true, sameSite: 'lax' as const, secure: req.secure || (config.production && req.protocol === 'https'), path: '/api/auth' });
const googleRedirectUri = (req: Request) => `${baseUrlOf(req)}/api/auth/google/callback`;

admin.get('/auth/google', (req, res) => {
  if (!googleEnabled()) throw notFound();
  rateLimit(`google:${clientIp(req)}`, 30, 15 * 60e3);
  const state = randomToken(18), nonce = randomToken(18);
  // Someone approving an app connection returns to that screen after signing in.
  const request = typeof req.query.request === 'string' && REQUEST_ID.test(req.query.request) ? req.query.request : '';
  res.cookie(OAUTH_COOKIE, `${state}.${nonce}.${request}`, { ...oauthCookie(req), maxAge: 10 * 60e3 });
  res.redirect(googleAuthUrl(googleRedirectUri(req), state, nonce));
});

admin.get('/auth/google/callback', async (req, res) => {
  if (!googleEnabled()) throw notFound();
  const [state, nonce, request = ''] = (readCookie(req, OAUTH_COOKIE) ?? '').split('.');
  const home = REQUEST_ID.test(request) ? `/connect?request=${request}` : '/';
  const fail = (code: string) => res.redirect(`${home}${home === '/' ? '?' : '&'}auth_error=${code}`);
  res.clearCookie(OAUTH_COOKIE, oauthCookie(req));
  const code = typeof req.query.code === 'string' ? req.query.code : '';
  // The state value ties this response to the browser that started the sign-in.
  if (!state || !nonce || typeof req.query.state !== 'string' || !safeEqual(req.query.state, state) || !code) return fail('google_failed');
  let profile;
  try { profile = await google.exchange(code, googleRedirectUri(req), nonce); } catch (err) {
    console.warn('[auth]', (err as Error).message);
    return fail('google_failed');
  }
  if (!profile.email || !profile.email_verified || !isValidEmail(profile.email)) return fail('google_unverified');
  let userId: string | undefined = (await db.query('select id from users where email=$1', [profile.email]))[0]?.id;
  if (!userId) {
    const id = randomId();
    const created = await db.tx(async (q) => {
      if ((await q.query('select count(*)::int as n from users'))[0].n > 0) return false;
      await q.query("insert into users (id, email, name, password_hash) values ($1,$2,$3,'')", [id, profile.email, profile.name.slice(0, 120) || profile.email]);
      return true;
    });
    if (!created) return fail('google_no_account');
    userId = id;
  }
  await startSession(req, res, userId);
  res.redirect(home);
});

admin.post('/logout', async (req, res) => {
  await endSession(req, res);
  res.json({ ok: true });
});

admin.use(requireAuth);

admin.put('/me', async (req, res) => {
  const body = parse(z.object({ name: z.string().trim().min(1).max(120).optional(), current_password: z.string().optional(), new_password: password.optional() }), req.body);
  if (body.new_password) {
    const row = (await db.query('select password_hash from users where id=$1', [req.user!.id]))[0];
    // An account created through Google has no password yet and may set one without a current password.
    if (row.password_hash !== '' && !verifyPassword(body.current_password ?? '', row.password_hash)) throw bad('bad_credentials');
    await db.query('update users set password_hash=$1 where id=$2', [hashPassword(body.new_password), req.user!.id]);
  }
  if (body.name) await db.query('update users set name=$1 where id=$2', [body.name, req.user!.id]);
  res.json({ ok: true });
});

// ---------- templates ----------

const roleSchema = z.object({ id: z.string().regex(/^[A-Za-z0-9_-]{1,24}$/), name: z.string().trim().min(1).max(60) });
const unit = z.number().min(0).max(1);
const fieldSchema = z.object({
  id: z.string().regex(/^[A-Za-z0-9_-]{1,24}$/),
  type: z.enum(FIELD_TYPES as [string, ...string[]]),
  role: z.string(),
  page: z.number().int().min(0),
  x: unit, y: unit, w: z.number().min(0.005).max(1), h: z.number().min(0.005).max(1),
  required: z.boolean(),
  label: z.string().trim().max(80).optional(),
  options: z.array(z.string().trim().min(1).max(80)).max(30).optional(),
});

async function getTemplate(id: string) {
  const t = (await db.query('select * from templates where id=$1 and archived_at is null', [id]))[0];
  if (!t) throw notFound();
  return t;
}

const templateView = (t: any, baseUrl: string) => ({
  id: t.id, name: t.name, pages: t.pages, roles: t.roles, fields: t.fields, share_enabled: t.share_enabled,
  share_url: `${baseUrl}/t/${t.share_slug}`, created_at: t.created_at, updated_at: t.updated_at,
});

admin.get('/templates', async (req, res) => {
  const rows = await db.query(
    `select t.id, t.name, t.pages, t.roles, t.fields, t.share_enabled, t.share_slug, t.created_at, t.updated_at,
            (select count(*)::int from submissions s where s.template_id = t.id) as submission_count
     from templates t where t.archived_at is null order by t.updated_at desc`,
  );
  res.json(rows.map((t) => ({ ...templateView(t, baseUrlOf(req)), submission_count: t.submission_count })));
});

admin.post('/templates', upload.single('file'), async (req, res) => {
  const file = req.file;
  if (!file) throw bad('file_required', 'Choose a PDF or image file');
  const head = file.buffer.subarray(0, 1024).toString('latin1');
  let bytes: Uint8Array;
  if (head.includes('%PDF-')) bytes = file.buffer;
  else if (file.buffer[0] === 0x89 && head.slice(1, 4) === 'PNG') bytes = await imageToPdf(file.buffer, 'image/png').catch(() => { throw bad('invalid_file'); });
  else if (file.buffer[0] === 0xff && file.buffer[1] === 0xd8) bytes = await imageToPdf(file.buffer, 'image/jpeg').catch(() => { throw bad('invalid_file'); });
  else throw bad('unsupported_file', 'Only PDF, PNG and JPEG files are supported');
  let normalized;
  try {
    normalized = await normalizePdf(bytes);
  } catch (e) {
    if (e instanceof PdfError) throw bad(e.code === 'encrypted' ? 'pdf_encrypted' : 'invalid_file');
    throw e;
  }
  const original = Buffer.from(file.originalname, 'latin1').toString('utf8');
  const name = String(req.body?.name || original.replace(/\.[^.]+$/, '') || 'Document').trim().slice(0, 200);
  const roleName = String(req.body?.role_name || 'Signer 1').trim().slice(0, 60);
  const id = randomId();
  await db.tx(async (q) => {
    const blob = await putBlob(q, normalized.bytes, 'application/pdf');
    await q.query(
      `insert into templates (id, name, created_by, blob_id, sha256, pages, roles, fields, share_slug)
       values ($1,$2,$3,$4,$5,$6::text::jsonb,$7::text::jsonb,'[]'::jsonb,$8)`,
      [id, name, req.user!.id, blob.id, blob.sha256, j(normalized.pages), j([{ id: 'r1', name: roleName }]), randomId(24)],
    );
  });
  res.status(201).json(templateView(await getTemplate(id), baseUrlOf(req)));
});

admin.get('/templates/:id', async (req, res) => {
  res.json(templateView(await getTemplate(req.params.id), baseUrlOf(req)));
});

admin.get('/templates/:id/document', async (req, res) => {
  const t = await getTemplate(req.params.id);
  const blob = await getBlob(t.blob_id);
  if (!blob) throw notFound();
  res.type('application/pdf').set('cache-control', 'private, max-age=3600').send(blob.data);
});

admin.put('/templates/:id', async (req, res) => {
  const t = await getTemplate(req.params.id);
  const body = parse(z.object({
    name: z.string().trim().min(1).max(200).optional(),
    roles: z.array(roleSchema).min(1).max(10).optional(),
    fields: z.array(fieldSchema).max(500).optional(),
    share_enabled: z.boolean().optional(),
  }), req.body);
  const roles: Role[] = body.roles ?? t.roles;
  const fields = (body.fields ?? t.fields) as Field[];
  if (new Set(roles.map((r) => r.id)).size !== roles.length) throw bad('duplicate_role');
  if (new Set(fields.map((f) => f.id)).size !== fields.length) throw bad('duplicate_field');
  for (const f of fields) {
    if (!roles.some((r) => r.id === f.role)) throw bad('unknown_role', `Field ${f.id} refers to a missing role`);
    if (f.page >= t.pages.length) throw bad('invalid_page');
    f.w = Math.min(f.w, 1 - f.x);
    f.h = Math.min(f.h, 1 - f.y);
    if (f.type === 'select' && !(f.options && f.options.length)) throw bad('options_required', 'A dropdown needs at least one option');
  }
  const share = body.share_enabled ?? t.share_enabled;
  if (share && roles.filter((r) => fields.some((f) => f.role === r.id)).length > 1) {
    throw bad('share_single_role', 'A public link is only available for documents with one signer');
  }
  await db.query(
    'update templates set name=$1, roles=$2::text::jsonb, fields=$3::text::jsonb, share_enabled=$4, updated_at=now() where id=$5',
    [body.name ?? t.name, j(roles), j(fields), share, t.id],
  );
  res.json(templateView(await getTemplate(t.id), baseUrlOf(req)));
});

admin.post('/templates/:id/duplicate', async (req, res) => {
  const t = await getTemplate(req.params.id);
  const id = randomId();
  const name = String(req.body?.name || `${t.name} (2)`).slice(0, 200);
  await db.query(
    `insert into templates (id, name, created_by, blob_id, sha256, pages, roles, fields, share_slug)
     values ($1,$2,$3,$4,$5,$6::text::jsonb,$7::text::jsonb,$8::text::jsonb,$9)`,
    [id, name, req.user!.id, t.blob_id, t.sha256, j(t.pages), j(t.roles), j(t.fields), randomId(24)],
  );
  res.status(201).json(templateView(await getTemplate(id), baseUrlOf(req)));
});

admin.delete('/templates/:id', async (req, res) => {
  const t = await getTemplate(req.params.id);
  await db.query('update templates set archived_at = now(), share_enabled = false where id=$1', [t.id]);
  res.json({ ok: true });
});

// ---------- submissions ----------

const signerSchema = z.object({
  role_id: z.string(),
  name: z.string().trim().max(120).default(''),
  phone: z.string().trim().max(30).nullish(),
  email: email.nullish().or(z.literal('')),
  locale: localeSchema.default('en'),
  auth_method: z.enum(['none', 'access_code', 'email_otp']).default('none'),
  access_code: z.string().trim().max(40).nullish(),
  require_id: z.boolean().default(false),
});

function submitterView(m: SubmitterRow, sub: SubmissionRow, settings: Awaited<ReturnType<typeof getSettings>>, baseUrl: string) {
  const open = sub.status === 'pending' && m.status !== 'completed' && m.status !== 'declined';
  return {
    id: m.id, role_id: m.role_id, position: m.position, name: m.name, email: m.email, phone: m.phone, locale: m.locale,
    status: m.status, auth_method: m.auth_method, access_code: m.access_code, require_id: m.require_id, id_number: m.id_number,
    sent_at: m.sent_at, sent_via: m.sent_via, opened_at: m.opened_at, completed_at: m.completed_at, declined_at: m.declined_at,
    decline_reason: m.decline_reason, ip: m.ip, locked_out: m.failed_attempts >= MAX_CODE_ATTEMPTS,
    share: open
      ? shareInfo({ baseUrl, slug: m.slug, locale: m.locale, name: m.name, phone: m.phone, email: m.email, document: sub.name, settings, custom: sub.message, reminder: !!m.sent_at })
      : null,
  };
}

async function submissionView(id: string, req: Request) {
  const loaded = await loadSubmission(id);
  if (!loaded) throw notFound();
  const { sub, submitters } = loaded;
  const settings = await getSettings();
  const events = await db.query('select id, type, submitter_id, data, ip, created_at from events where submission_id=$1 order by id', [id]);
  return {
    id: sub.id, name: sub.name, status: sub.status, template_id: sub.template_id, signing_order: sub.signing_order, message: sub.message,
    locale: sub.locale, source: sub.source, roles: sub.roles, page_count: sub.pages.length, field_count: sub.fields.length,
    original_sha256: sub.original_sha256, final_sha256: sub.final_sha256, has_final: !!sub.final_blob_id,
    expires_at: sub.expires_at, completed_at: sub.completed_at, voided_at: sub.voided_at, created_at: sub.created_at,
    download_url: `${baseUrlOf(req)}/api/submissions/${sub.id}/download`,
    submitters: submitters.map((m) => submitterView(m, sub, settings, baseUrlOf(req))),
    events,
  };
}

admin.get('/submissions', async (req, res) => {
  await expireOverdue();
  const q = parse(z.object({
    status: z.enum(['pending', 'completed', 'declined', 'voided', 'expired']).optional(),
    q: z.string().trim().max(100).optional(),
    template_id: z.string().optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
    offset: z.coerce.number().int().min(0).default(0),
  }), req.query);
  const like = q.q ? `%${q.q.replace(/[%_\\]/g, '\\$&')}%` : null;
  const where = `($1::text is null or s.status = $1)
    and ($2::text is null or s.template_id = $2)
    and ($3::text is null or s.name ilike $3 or exists (
      select 1 from submitters m where m.submission_id = s.id and (m.name ilike $3 or m.phone ilike $3 or m.email ilike $3)))`;
  const params = [q.status ?? null, q.template_id ?? null, like];
  const rows = await db.query(
    `select s.id, s.name, s.status, s.source, s.created_at, s.completed_at, s.expires_at,
       (select json_agg(json_build_object('id', m.id, 'name', m.name, 'status', m.status, 'phone', m.phone, 'email', m.email) order by m.position)
          from submitters m where m.submission_id = s.id) as submitters
     from submissions s where ${where} order by s.created_at desc limit $4 offset $5`,
    [...params, q.limit, q.offset],
  );
  const total = (await db.query(`select count(*)::int as n from submissions s where ${where}`, params))[0].n;
  const counts = await db.query('select status, count(*)::int as n from submissions group by status');
  res.json({ items: rows, total, counts: Object.fromEntries(counts.map((c) => [c.status, c.n])) });
});

admin.post('/submissions', async (req, res) => {
  const body = parse(z.object({
    template_id: z.string(),
    name: z.string().trim().max(200).optional(),
    signing_order: z.enum(['parallel', 'sequential']).default('parallel'),
    message: z.string().trim().max(1000).nullish(),
    locale: localeSchema.optional(),
    expires_in_days: z.number().int().min(1).max(365).nullish(),
    send_email: z.boolean().default(false),
    signers: z.array(signerSchema).min(1).max(10),
  }), req.body);
  const t = await getTemplate(body.template_id);
  const settings = await getSettings();
  const created = await createSubmission({
    template: t,
    name: body.name,
    created_by: req.user!.id,
    actor: req.user!.name,
    signing_order: body.signing_order,
    message: body.message,
    locale: body.locale ?? settings.default_locale,
    source: req.viaApiKey ? 'api' : 'manual',
    expires_at: body.expires_in_days ? new Date(Date.now() + body.expires_in_days * 86400e3) : null,
    signers: body.signers.map((s) => ({ ...s, email: s.email || null })),
  }, req);
  if (body.send_email && emailConfigured(settings)) {
    const { sub, submitters } = (await loadSubmission(created.id))!;
    const targets = sub.signing_order === 'sequential' ? submitters.slice(0, 1) : submitters;
    for (const m of targets) {
      await emailInvite(sub, m, baseUrlOf(req), req).catch((e) => console.warn(`[mail] invite to ${m.email} failed: ${e.message}`));
    }
  }
  res.status(201).json(await submissionView(created.id, req));
});

admin.get('/submissions/:id', async (req, res) => {
  await expireOverdue();
  res.json(await submissionView(req.params.id, req));
});

admin.get('/submissions/:id/download', async (req, res) => {
  const loaded = await loadSubmission(req.params.id);
  if (!loaded) throw notFound();
  let { sub } = loaded;
  if (sub.status === 'completed' && !sub.final_blob_id) {
    await finalizeSubmission(sub.id, baseUrlOf(req));
    sub = (await loadSubmission(sub.id))!.sub;
  }
  const filename = encodeURIComponent(`${sub.name}.pdf`);
  res.type('application/pdf').set('content-disposition', `${req.query.inline ? 'inline' : 'attachment'}; filename*=UTF-8''${filename}`);
  if (sub.final_blob_id) res.send((await getBlob(sub.final_blob_id))!.data);
  else res.send(await currentPdf(sub, loaded.submitters));
});

admin.post('/submissions/:id/void', async (req, res) => {
  const updated = await db.query("update submissions set status='voided', voided_at=now() where id=$1 and status in ('pending','expired') returning id", [req.params.id]);
  if (!updated.length) throw bad('not_pending', 'Only documents that are still waiting can be voided');
  await logEvent(db, req.params.id, null, 'voided', { actor: req.user!.name }, req);
  void fireWebhook('submission.voided', { id: req.params.id });
  res.json(await submissionView(req.params.id, req));
});

admin.delete('/submissions/:id', async (req, res) => {
  const sub = (await db.query('select final_blob_id from submissions where id=$1', [req.params.id]))[0];
  if (!sub) throw notFound();
  await db.tx(async (q) => {
    await q.query('delete from submissions where id=$1', [req.params.id]);
    if (sub.final_blob_id) await q.query('delete from blobs where id=$1', [sub.final_blob_id]);
  });
  res.json({ ok: true });
});

async function getSubmitter(id: string): Promise<{ m: SubmitterRow; sub: SubmissionRow }> {
  const m = (await db.query<SubmitterRow>('select * from submitters where id=$1', [id]))[0];
  if (!m) throw notFound();
  const sub = (await db.query<SubmissionRow>('select * from submissions where id=$1', [m.submission_id]))[0];
  return { m, sub };
}

admin.put('/submitters/:id', async (req, res) => {
  const { m, sub } = await getSubmitter(req.params.id);
  if (m.status === 'completed' || m.status === 'declined' || sub.status !== 'pending') throw bad('not_pending');
  const body = parse(z.object({
    name: z.string().trim().max(120).optional(),
    phone: z.string().trim().max(30).nullish(),
    email: email.nullish().or(z.literal('')),
    locale: localeSchema.optional(),
    reset_attempts: z.boolean().optional(),
  }), req.body);
  await db.query(
    'update submitters set name=$1, phone=$2, email=$3, locale=$4, failed_attempts = case when $5 then 0 else failed_attempts end where id=$6',
    [body.name ?? m.name, body.phone === undefined ? m.phone : body.phone || null, body.email === undefined ? m.email : body.email || null,
      body.locale ?? m.locale, !!body.reset_attempts, m.id],
  );
  res.json(await submissionView(sub.id, req));
});

admin.post('/submitters/:id/sent', async (req, res) => {
  const { m, sub } = await getSubmitter(req.params.id);
  const body = parse(z.object({ channel: z.enum(['whatsapp', 'link', 'sms', 'email']) }), req.body);
  if (sub.status !== 'pending' || m.status === 'completed' || m.status === 'declined') throw bad('not_pending');
  await markSent(m, body.channel, req);
  res.json(await submissionView(sub.id, req));
});

admin.post('/submitters/:id/email', async (req, res) => {
  const { m, sub } = await getSubmitter(req.params.id);
  if (sub.status !== 'pending' || m.status === 'completed' || m.status === 'declined') throw bad('not_pending');
  if (!m.email) throw bad('email_required', 'This signer has no email address');
  const ok = await emailInvite(sub, m, baseUrlOf(req), req).catch((e) => { throw new HttpError(502, 'email_failed', e.message); });
  if (!ok) throw bad('email_not_configured', 'Email sending is not configured');
  res.json(await submissionView(sub.id, req));
});

// ---------- settings ----------

function adminOnly(req: Request) {
  if (req.user!.role !== 'admin') throw new HttpError(403, 'forbidden');
}

async function settingsView(req: Request) {
  const s = await getSettings();
  return {
    org_name: s.org_name, default_locale: s.default_locale, country_code: s.country_code, timezone: s.timezone,
    webhook_url: s.webhook_url, webhook_secret: await getOrCreateSecret('webhook'),
    contact_email: s.contact_email, privacy_text: s.privacy_text,
    smtp: s.smtp ? { ...s.smtp, pass: '', has_pass: !!s.smtp.pass } : null,
    email_enabled: emailConfigured(s),
    email_from_env: !s.smtp?.host && !!config.smtpUrl,
    base_url: baseUrlOf(req),
    base_url_configured: !!config.baseUrl,
    secrets_encrypted: !!config.appSecret,
    seal: await getSealInfo(s.org_name),
    users: await db.query('select id, name, email, role, created_at from users order by created_at'),
    api_keys: await db.query('select id, name, created_at, last_used_at from api_keys where user_id=$1 order by created_at', [req.user!.id]),
    connections: await listConnections(req.user!.id),
  };
}

// ---------- connections of AI apps (see ../oauth.ts) ----------

/** Approving a connection is something a person does in the browser, never a key or another app. */
function inPerson(req: Request) { if (req.viaApiKey) throw new HttpError(403, 'forbidden'); }

admin.get('/oauth/requests/:id', async (req, res) => {
  inPerson(req);
  res.json(await describeRequest(String(req.params.id)));
});

admin.post('/oauth/requests/:id/approve', async (req, res) => {
  inPerson(req);
  res.json({ redirect: await approveRequest(String(req.params.id), req.user!.id) });
});

admin.post('/oauth/requests/:id/deny', async (req, res) => {
  inPerson(req);
  res.json({ redirect: await denyRequest(String(req.params.id)) });
});

admin.delete('/oauth/connections/:id', async (req, res) => {
  inPerson(req);
  await removeConnection(String(req.params.id), req.user!.id);
  res.json({ ok: true });
});

admin.get('/settings', async (req, res) => {
  res.json(await settingsView(req));
});

admin.put('/settings', async (req, res) => {
  adminOnly(req);
  const body = parse(z.object({
    org_name: z.string().trim().min(1).max(80).optional(),
    default_locale: localeSchema.optional(),
    country_code: z.string().regex(/^\d{1,4}$/).optional(),
    timezone: z.string().max(60).refine((tz) => { try { new Intl.DateTimeFormat('en', { timeZone: tz }); return true; } catch { return false; } }, 'unknown timezone').optional(),
    webhook_url: z.union([z.literal(''), z.string().url().max(500)]).optional(),
    contact_email: z.union([z.literal(''), email]).optional(),
    privacy_text: z.string().trim().max(30000).optional(),
    smtp: z.object({
      host: z.string().trim().max(200), port: z.number().int().min(1).max(65535), secure: z.boolean(),
      user: z.string().trim().max(200), pass: z.string().max(500).optional(), from: z.string().trim().max(200),
    }).nullable().optional(),
  }), req.body);
  const { smtp, ...rest } = body;
  const patch: Parameters<typeof saveSettings>[0] = rest;
  if (smtp !== undefined) {
    const current = (await getSettings()).smtp;
    // An empty password keeps the stored one, so the form never has to echo it back.
    patch.smtp = smtp && smtp.host ? { ...smtp, pass: smtp.pass || current?.pass || '' } : null;
  }
  await saveSettings(patch);
  res.json(await settingsView(req));
});

admin.post('/settings/test-email', async (req, res) => {
  adminOnly(req);
  const body = parse(z.object({ to: email }), req.body);
  const s = await getSettings();
  await sendMail({ to: body.to, locale: s.default_locale, subject: `${s.org_name}: test`, greeting: 'Hello,', body: 'Email delivery is working.' }, s)
    .catch((e) => { throw new HttpError(502, 'email_failed', e.message); });
  res.json({ ok: true });
});

admin.post('/settings/seal', upload.single('file'), async (req, res) => {
  adminOnly(req);
  if (!req.file) throw bad('file_required');
  await uploadSeal(req.file.buffer, String(req.body?.passphrase ?? '')).catch((e) => { throw bad('invalid_certificate', e.message); });
  res.json(await settingsView(req));
});

admin.post('/settings/seal/regenerate', async (req, res) => {
  adminOnly(req);
  await regenerateSeal((await getSettings()).org_name);
  res.json(await settingsView(req));
});

admin.post('/api-keys', async (req, res) => {
  const body = parse(z.object({ name: z.string().trim().min(1).max(60) }), req.body);
  const token = `ds_${randomToken(30)}`;
  await db.query('insert into api_keys (id, user_id, name, token_hash) values ($1,$2,$3,$4)', [randomId(), req.user!.id, body.name, sha256Hex(token)]);
  res.status(201).json({ token });
});

admin.delete('/api-keys/:id', async (req, res) => {
  await db.query('delete from api_keys where id=$1 and user_id=$2', [req.params.id, req.user!.id]);
  res.json({ ok: true });
});

admin.post('/users', async (req, res) => {
  adminOnly(req);
  // The password may be left out when Google sign-in is on: the person then signs in with Google only.
  const body = parse(z.object({ name: z.string().trim().min(1).max(120), email, password: z.preprocess((v) => (v === '' ? undefined : v), password.optional()) }), req.body);
  if (!body.password && !googleEnabled()) throw bad('invalid_input', 'password is required');
  if ((await db.query('select 1 from users where email=$1', [body.email])).length) throw bad('email_taken', 'A user with this email already exists');
  await db.query('insert into users (id, email, name, password_hash) values ($1,$2,$3,$4)', [randomId(), body.email, body.name, body.password ? hashPassword(body.password) : '']);
  res.status(201).json(await settingsView(req));
});

admin.delete('/users/:id', async (req, res) => {
  adminOnly(req);
  if (req.params.id === req.user!.id) throw bad('cannot_delete_self', 'You cannot remove your own account');
  await db.query('delete from users where id=$1', [req.params.id]);
  res.json(await settingsView(req));
});
