import crypto from 'node:crypto';
import { Router, type Request } from 'express';
import { z } from 'zod';
import { LOCALES, type DeviceSignature, type Field, type Values } from '../../shared/types';
import { st } from '../../shared/i18n';
import { canonicalValues, isValidEmail, isValidIdNumber, validateFieldValue } from '../../shared/util';
import { db, getBlob, j } from '../db';
import { hmacHex, safeEqual, sha256Hex } from '../crypto';
import { HttpError, bad, baseUrlOf, clientIp, notFound, parse, rateLimit, userAgent } from '../http';
import { getOrCreateSecret, getSettings } from '../settings';
import { emailConfigured, fireWebhook, sendMail } from '../notify';
import {
  MAX_CODE_ATTEMPTS, createSubmission, currentPdf, emailInvite, expireOverdue, finalizeSubmission, logEvent,
  type SubmissionRow, type SubmitterRow,
} from '../core';

export const pub = Router();
const localeSchema = z.enum(LOCALES as [string, ...string[]]) as z.ZodType<'en' | 'he' | 'ar'>;

type State = 'ready' | 'locked' | 'waiting' | 'completed' | 'declined' | 'voided' | 'expired';

interface Ctx { m: SubmitterRow; sub: SubmissionRow; siblings: SubmitterRow[]; unlocked: boolean; state: State }

async function unlockToken(m: SubmitterRow): Promise<string> {
  return hmacHex(await getOrCreateSecret('unlock'), `unlock:${m.id}`);
}

async function load(req: Request): Promise<Ctx> {
  const slug = String(req.params.slug);
  if (!/^[A-Za-z0-9]{20,64}$/.test(slug)) throw notFound();
  await expireOverdue();
  const m = (await db.query<SubmitterRow>('select * from submitters where slug=$1', [slug]))[0];
  if (!m) throw notFound();
  const sub = (await db.query<SubmissionRow>('select * from submissions where id=$1', [m.submission_id]))[0];
  const siblings = await db.query<SubmitterRow>('select * from submitters where submission_id=$1 order by position', [sub.id]);
  const given = String(req.get('x-unlock') ?? req.query.u ?? '');
  const unlocked = m.auth_method === 'none' || (!!given && safeEqual(given, await unlockToken(m)));
  let state: State;
  if (sub.status === 'voided') state = 'voided';
  else if (!unlocked) state = 'locked';
  else if (m.status === 'completed') state = 'completed';
  else if (m.status === 'declined' || sub.status === 'declined') state = 'declined';
  else if (sub.status === 'expired') state = 'expired';
  else if (sub.signing_order === 'sequential' && siblings.some((o) => o.position < m.position && o.status !== 'completed')) state = 'waiting';
  else state = 'ready';
  return { m, sub, siblings, unlocked, state };
}

const maskEmail = (e: string) => e.replace(/^(.).*?(.?)@(.).*(\.[^.]+)$/, '$1***$2@$3***$4');

pub.get('/sign/:slug', async (req, res) => {
  const ctx = await load(req);
  const { m, sub, siblings, state } = ctx;
  const settings = await getSettings();
  if ((state === 'ready' || state === 'waiting') && !m.opened_at) {
    await db.query("update submitters set opened_at = now(), status = case when status in ('pending','sent') then 'opened' else status end where id=$1 and opened_at is null", [m.id]);
    await logEvent(db, sub.id, m.id, 'opened', {}, req);
    void fireWebhook('submitter.opened', { submission_id: sub.id, submitter_id: m.id, name: m.name });
  }
  const visible = state !== 'locked' && state !== 'voided';
  res.json({
    state,
    org_name: settings.org_name,
    locale: m.locale,
    auth_method: m.auth_method,
    locked_out: m.failed_attempts >= MAX_CODE_ATTEMPTS,
    email_hint: m.auth_method === 'email_otp' && m.email ? maskEmail(m.email) : null,
    document: visible ? { id: sub.id, name: sub.name, sha256: sub.original_sha256, pages: sub.pages } : { name: sub.name },
    signer: visible ? { id: m.id, name: m.name, phone: m.phone, email: m.email, role: sub.roles.find((r) => r.id === m.role_id)?.name ?? '' } : null,
    require_id: m.require_id,
    multi_party: siblings.length > 1,
    fields: state === 'ready' ? sub.fields.filter((f) => f.role === m.role_id) : [],
    submission_completed: sub.status === 'completed',
    signers_done: siblings.filter((o) => o.status === 'completed').length,
    signers_total: siblings.length,
    decline_reason: state === 'declined' ? siblings.find((o) => o.status === 'declined')?.decline_reason ?? null : null,
  });
});

pub.post('/sign/:slug/otp', async (req, res) => {
  const { m, sub } = await load(req);
  if (m.auth_method !== 'email_otp' || !m.email) throw bad('not_applicable');
  if (m.failed_attempts >= MAX_CODE_ATTEMPTS) throw new HttpError(423, 'locked_out');
  if (m.otp_sent_at && Date.now() - new Date(m.otp_sent_at).getTime() < 30e3) throw new HttpError(429, 'rate_limited', 'Please wait before requesting another code');
  rateLimit(`otp:${m.id}`, 8, 3600e3);
  const settings = await getSettings();
  if (!emailConfigured(settings)) throw new HttpError(503, 'email_not_configured');
  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
  const locale = parse(z.object({ locale: localeSchema.optional() }), req.body ?? {}).locale ?? m.locale;
  await db.query("update submitters set otp_hash=$1, otp_expires_at = now() + interval '10 minutes', otp_sent_at = now() where id=$2", [sha256Hex(`${m.id}:${code}`), m.id]);
  await sendMail({
    to: m.email, locale,
    subject: st(locale, 'email.otp_subject', { code }),
    greeting: m.name ? st(locale, 'email.greeting', { name: m.name }) : st(locale, 'email.greeting_noname'),
    body: st(locale, 'email.otp_body', { document: sub.name }),
    code,
  }, settings).catch((e) => { throw new HttpError(502, 'email_failed', e.message); });
  await logEvent(db, sub.id, m.id, 'otp_sent', {}, req);
  res.json({ ok: true });
});

pub.post('/sign/:slug/unlock', async (req, res) => {
  const { m, sub } = await load(req);
  const body = parse(z.object({ code: z.string().trim().min(1).max(40) }), req.body);
  if (m.auth_method === 'none') { res.json({ token: await unlockToken(m) }); return; }
  if (m.failed_attempts >= MAX_CODE_ATTEMPTS) throw new HttpError(423, 'locked_out');
  rateLimit(`unlock:${clientIp(req)}`, 30, 15 * 60e3);
  let ok = false;
  if (m.auth_method === 'access_code') ok = !!m.access_code && safeEqual(body.code, m.access_code);
  else ok = !!m.otp_hash && !!m.otp_expires_at && new Date(m.otp_expires_at).getTime() > Date.now() && safeEqual(sha256Hex(`${m.id}:${body.code}`), m.otp_hash);
  if (!ok) {
    const left = MAX_CODE_ATTEMPTS - (await db.query('update submitters set failed_attempts = failed_attempts + 1 where id=$1 returning failed_attempts', [m.id]))[0].failed_attempts;
    await logEvent(db, sub.id, m.id, 'failed_code', {}, req);
    throw new HttpError(left <= 0 ? 423 : 401, left <= 0 ? 'locked_out' : 'wrong_code', undefined, { attempts_left: Math.max(0, left) });
  }
  await db.query('update submitters set failed_attempts = 0, otp_hash = null, verified_at = coalesce(verified_at, now()) where id=$1', [m.id]);
  if (!m.verified_at) await logEvent(db, sub.id, m.id, 'verified', { method: m.auth_method }, req);
  res.json({ token: await unlockToken(m) });
});

pub.get('/sign/:slug/document', async (req, res) => {
  const { sub, siblings, state } = await load(req);
  if (state === 'locked' || state === 'voided') throw new HttpError(403, 'forbidden');
  res.type('application/pdf').set('cache-control', 'no-store').send(await currentPdf(sub, siblings));
});

pub.get('/sign/:slug/download', async (req, res) => {
  const ctx = await load(req);
  if (ctx.state !== 'completed') throw new HttpError(403, 'forbidden');
  let { sub } = ctx;
  if (sub.status === 'completed' && !sub.final_blob_id) {
    await finalizeSubmission(sub.id, baseUrlOf(req));
    sub = (await db.query<SubmissionRow>('select * from submissions where id=$1', [sub.id]))[0];
  }
  res.type('application/pdf').set('content-disposition', `attachment; filename*=UTF-8''${encodeURIComponent(`${sub.name}.pdf`)}`).set('cache-control', 'no-store');
  if (sub.final_blob_id) res.send((await getBlob(sub.final_blob_id))!.data);
  else res.send(await currentPdf(sub, ctx.siblings));
});

/**
 * Verifies the signature the signer's browser made with a key pair generated on their device.
 * The signed payload must bind this signer to this document and to exactly the submitted values.
 */
async function checkDeviceSignature(sig: DeviceSignature, m: SubmitterRow, sub: SubmissionRow, values: Values): Promise<void> {
  let payload: any;
  try { payload = JSON.parse(sig.payload); } catch { throw bad('invalid_device_signature'); }
  const expected = sha256Hex(canonicalValues(values));
  if (payload.submitter_id !== m.id || payload.document_sha256 !== sub.original_sha256 || payload.values_sha256 !== expected) {
    throw bad('invalid_device_signature');
  }
  const jwk = sig.public_key;
  if (jwk.kty !== 'EC' || jwk.crv !== 'P-256' || jwk.d) throw bad('invalid_device_signature');
  const key = await crypto.subtle.importKey('jwk', jwk as any, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']).catch(() => null);
  const ok = key && (await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, Buffer.from(sig.signature, 'base64'), Buffer.from(sig.payload, 'utf8')));
  if (!ok) throw bad('invalid_device_signature');
}

pub.post('/sign/:slug/complete', async (req, res) => {
  const { m, sub, siblings, state } = await load(req);
  if (state !== 'ready') throw new HttpError(409, 'not_ready', undefined, { state });
  const body = parse(z.object({
    values: z.record(z.string(), z.union([z.string().max(1_500_000), z.boolean()])),
    consent: z.literal(true, 'consent is required'),
    name: z.string().trim().max(120).optional(),
    id_number: z.string().trim().max(12).optional(),
    locale: localeSchema.optional(),
    device_signature: z.object({
      alg: z.literal('ECDSA-P256-SHA256'),
      public_key: z.record(z.string(), z.any()),
      signature: z.string().max(400),
      payload: z.string().max(2000),
    }).nullish(),
  }), req.body);
  const own: Field[] = sub.fields.filter((f) => f.role === m.role_id);
  const values: Values = {};
  const errors: Record<string, string> = {};
  for (const f of own) {
    const v = body.values[f.id];
    const err = validateFieldValue(f, v);
    if (err) errors[f.id] = err;
    else if (v !== undefined && v !== '' && v !== false) values[f.id] = typeof v === 'string' && f.type !== 'signature' && f.type !== 'initials' && f.type !== 'image' ? v.trim() : v;
  }
  if (Object.keys(errors).length) throw new HttpError(422, 'invalid_fields', undefined, { fields: errors });
  const name = (m.name || body.name || '').trim();
  if (!name) throw new HttpError(422, 'name_required');
  if (m.require_id && !isValidIdNumber(body.id_number ?? '')) throw new HttpError(422, 'id_number_invalid');
  const device = (body.device_signature ?? null) as DeviceSignature | null;
  if (device) await checkDeviceSignature(device, m, sub, values);

  const updated = await db.query(
    `update submitters set status='completed', field_values=$1::text::jsonb, name=$2, id_number=$3, consent_at=now(), completed_at=now(),
       ip=$4, user_agent=$5, device_signature=$6::text::jsonb, locale=$7, opened_at = coalesce(opened_at, now())
     where id=$8 and status not in ('completed','declined') returning id`,
    [j(values), name, m.require_id ? body.id_number : m.id_number, clientIp(req), userAgent(req), device ? j(device) : null, body.locale ?? m.locale, m.id],
  );
  if (!updated.length) throw new HttpError(409, 'not_ready');
  await logEvent(db, sub.id, m.id, 'completed', { consent: true }, req);
  void fireWebhook('submitter.completed', { submission_id: sub.id, submitter_id: m.id, name });

  const remaining = siblings.filter((o) => o.id !== m.id && o.status !== 'completed');
  let allDone = false;
  if (!remaining.length) {
    const done = await db.query("update submissions set status='completed', completed_at=now() where id=$1 and status='pending' returning id", [sub.id]);
    if (done.length) {
      allDone = true;
      // Seal before answering so the signer can download the finished document straight away.
      await finalizeSubmission(sub.id, baseUrlOf(req)).catch((e) => console.error(`[finalize] ${sub.id} failed, will retry on download:`, e));
    }
  } else if (sub.signing_order === 'sequential') {
    const next = remaining.sort((a, b) => a.position - b.position)[0];
    if (next.email && !next.sent_at) emailInvite(sub, next, baseUrlOf(req)).catch((e) => console.warn(`[mail] invite failed: ${e.message}`));
  }
  res.json({ state: 'completed', submission_completed: allDone });
});

pub.post('/sign/:slug/decline', async (req, res) => {
  const { m, sub, state } = await load(req);
  if (state !== 'ready' && state !== 'waiting') throw new HttpError(409, 'not_ready', undefined, { state });
  const body = parse(z.object({ reason: z.string().trim().max(500).default('') }), req.body ?? {});
  await db.tx(async (q) => {
    await q.query("update submitters set status='declined', declined_at=now(), decline_reason=$1, ip=$2, user_agent=$3 where id=$4", [body.reason || null, clientIp(req), userAgent(req), m.id]);
    await q.query("update submissions set status='declined' where id=$1 and status='pending'", [sub.id]);
    await logEvent(q, sub.id, m.id, 'declined', { reason: body.reason }, req);
  });
  void fireWebhook('submitter.declined', { submission_id: sub.id, submitter_id: m.id, name: m.name, reason: body.reason });
  const settings = await getSettings();
  const creator = sub.created_by ? (await db.query('select name, email from users where id=$1', [sub.created_by]))[0] : null;
  if (creator && emailConfigured(settings)) {
    sendMail({
      to: creator.email, locale: sub.locale,
      subject: st(sub.locale, 'email.declined_subject', { name: m.name || '—', document: sub.name }),
      greeting: st(sub.locale, 'email.greeting', { name: creator.name }),
      body: st(sub.locale, 'email.declined_body', { name: m.name || '—', document: sub.name, reason: body.reason || '—' }),
    }, settings).catch(() => {});
  }
  res.json({ state: 'declined' });
});

// ---------- public template link: every visitor signs their own copy ----------

async function sharedTemplate(slug: string) {
  const t = (await db.query('select * from templates where share_slug=$1 and share_enabled and archived_at is null', [slug]))[0];
  if (!t) throw notFound();
  return t;
}

pub.get('/share/:slug', async (req, res) => {
  const t = await sharedTemplate(req.params.slug);
  const settings = await getSettings();
  res.json({ name: t.name, org_name: settings.org_name, default_locale: settings.default_locale, page_count: t.pages.length });
});

pub.post('/share/:slug', async (req, res) => {
  const t = await sharedTemplate(req.params.slug);
  rateLimit(`share:${clientIp(req)}`, 30, 3600e3);
  const body = parse(z.object({
    name: z.string().trim().min(2).max(120),
    phone: z.string().trim().max(30).optional(),
    email: z.union([z.literal(''), z.string().trim().max(200).refine(isValidEmail, 'invalid email')]).optional(),
    locale: localeSchema,
  }), req.body);
  const settings = await getSettings();
  const role = t.roles.find((r: any) => t.fields.some((f: Field) => f.role === r.id)) ?? t.roles[0];
  const created = await createSubmission({
    template: t,
    name: `${t.name} - ${body.name}`,
    created_by: t.created_by,
    actor: settings.org_name,
    signing_order: 'parallel',
    locale: settings.default_locale,
    source: 'link',
    signers: [{ role_id: role.id, name: body.name, phone: body.phone || null, email: body.email || null, locale: body.locale, auth_method: 'none' }],
  }, req);
  const m = created.submitters[0];
  await db.query("update submitters set sent_at=now(), sent_via='public_link', status='sent' where id=$1", [m.id]);
  await logEvent(db, created.id, m.id, 'sent', { channel: 'public_link' }, req);
  res.status(201).json({ slug: m.slug });
});

// ---------- verification ----------

const mask = (name: string) => name.split(/\s+/).map((p) => (p.length <= 1 ? p : p[0] + '•'.repeat(Math.min(4, p.length - 1)))).join(' ');

async function verifyView(sub: any) {
  const signers = await db.query('select name, completed_at from submitters where submission_id=$1 order by position', [sub.id]);
  return { id: sub.id, name: sub.name, completed_at: sub.completed_at, signers: signers.map((s) => ({ name: mask(s.name), completed_at: s.completed_at })) };
}

/** The browser hashes the file locally and sends only the hash, so the document never leaves the device. */
pub.post('/verify', async (req, res) => {
  rateLimit(`verify:${clientIp(req)}`, 60, 15 * 60e3);
  const body = parse(z.object({ sha256: z.string().regex(/^[a-f0-9]{64}$/), id: z.string().max(40).optional() }), req.body);
  const sub = (await db.query("select id, name, completed_at from submissions where final_sha256=$1 and status='completed'", [body.sha256]))[0];
  if (sub && (!body.id || body.id === sub.id)) { res.json({ match: true, document: await verifyView(sub) }); return; }
  res.json({ match: false });
});

/** What the public pages (privacy policy, footers) need to know about the organisation. */
pub.get('/site', async (_req, res) => {
  const s = await getSettings();
  res.json({ org_name: s.org_name, default_locale: s.default_locale, contact_email: s.contact_email, privacy_text: s.privacy_text });
});

pub.get('/verify/:id', async (req, res) => {
  rateLimit(`verify:${clientIp(req)}`, 60, 15 * 60e3);
  const sub = (await db.query("select id, name, completed_at from submissions where id=$1 and status='completed'", [req.params.id]))[0];
  if (!sub) throw notFound();
  const settings = await getSettings();
  res.json({ org_name: settings.org_name, document: await verifyView(sub) });
});
