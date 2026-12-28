import type { Request } from 'express';
import type { AuthMethod, Field, Locale, PageInfo, Role, SigningOrder, Values } from '../shared/types';
import { st } from '../shared/i18n';
import { db, getBlob, j, putBlob, randomId, type Q } from './db';
import { HttpError, clientIp, userAgent } from './http';
import { buildFilledPdf, buildFinalPdf, type FinalContext } from './pdf/render';
import { emailConfigured, fireWebhook, sendInviteEmail, sendMail, signingLink } from './notify';
import { getSettings } from './settings';

export const MAX_CODE_ATTEMPTS = 10;

export interface SubmissionRow {
  id: string; template_id: string | null; name: string; created_by: string | null; status: string;
  signing_order: SigningOrder; message: string | null; locale: Locale; source: string; blob_id: string;
  original_sha256: string; pages: PageInfo[]; roles: Role[]; fields: Field[]; final_blob_id: string | null;
  final_sha256: string | null; expires_at: Date | null; completed_at: Date | null; voided_at: Date | null; created_at: Date;
}

export interface SubmitterRow {
  id: string; submission_id: string; role_id: string; position: number; name: string; email: string | null;
  phone: string | null; locale: Locale; slug: string; status: string; auth_method: AuthMethod; access_code: string | null;
  require_id: boolean; id_number: string | null; field_values: Values; failed_attempts: number; otp_hash: string | null;
  otp_expires_at: Date | null; otp_sent_at: Date | null; verified_at: Date | null; sent_at: Date | null; sent_via: string | null;
  opened_at: Date | null; consent_at: Date | null; completed_at: Date | null; declined_at: Date | null;
  decline_reason: string | null; ip: string | null; user_agent: string | null; device_signature: any; created_at: Date;
}

export async function logEvent(q: Q, submissionId: string, submitterId: string | null, type: string, data: Record<string, unknown> = {}, req?: Request): Promise<void> {
  await q.query(
    'insert into events (submission_id, submitter_id, type, data, ip, user_agent) values ($1,$2,$3,$4::text::jsonb,$5,$6)',
    [submissionId, submitterId, type, j(data), req ? clientIp(req) : null, req ? userAgent(req) : null],
  );
}

/** Marks overdue pending submissions as expired. Cheap enough to run before reads. */
export async function expireOverdue(): Promise<void> {
  await db.query("update submissions set status='expired' where status='pending' and expires_at is not null and expires_at < now()");
}

export interface NewSigner {
  role_id: string; name: string; phone?: string | null; email?: string | null; locale: Locale;
  auth_method: AuthMethod; access_code?: string | null; require_id?: boolean;
}

export interface NewSubmission {
  template: { id: string | null; name: string; blob_id: string; sha256: string; pages: PageInfo[]; roles: Role[]; fields: Field[] };
  name?: string;
  created_by: string | null;
  actor: string;
  signing_order: SigningOrder;
  message?: string | null;
  locale: Locale;
  source: 'manual' | 'link' | 'api';
  expires_at?: Date | null;
  signers: NewSigner[];
}

export async function createSubmission(input: NewSubmission, req?: Request): Promise<{ id: string; submitters: { id: string; slug: string; role_id: string }[] }> {
  const { template } = input;
  if (!template.fields.length) throw new HttpError(400, 'no_fields', 'Add at least one field to the template before sending it');
  const byRole = new Map(input.signers.map((s) => [s.role_id, s]));
  if (byRole.size !== input.signers.length) throw new HttpError(400, 'duplicate_role', 'Each role can have only one signer');
  for (const s of input.signers) {
    if (!template.roles.some((r) => r.id === s.role_id)) throw new HttpError(400, 'unknown_role', `Unknown role ${s.role_id}`);
    if (s.auth_method === 'access_code' && !(s.access_code && s.access_code.length >= 4)) throw new HttpError(400, 'access_code_required', 'Access code must have at least 4 characters');
    if (s.auth_method === 'email_otp' && !s.email) throw new HttpError(400, 'email_required', 'An email address is required for one-time codes');
  }
  for (const role of template.roles) {
    if (!byRole.has(role.id) && template.fields.some((f) => f.role === role.id)) {
      throw new HttpError(400, 'missing_signer', `No signer given for "${role.name}"`);
    }
  }
  const roles = template.roles.filter((r) => byRole.has(r.id));
  if (!roles.length) throw new HttpError(400, 'missing_signer', 'At least one signer is required');
  const id = randomId(16);
  const submitters = roles.map((role, position) => ({ id: randomId(14), slug: randomId(32), role_id: role.id, position, signer: byRole.get(role.id)! }));
  await db.tx(async (q) => {
    await q.query(
      `insert into submissions (id, template_id, name, created_by, signing_order, message, locale, source, blob_id, original_sha256, pages, roles, fields, expires_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::text::jsonb,$12::text::jsonb,$13::text::jsonb,$14)`,
      [id, template.id, (input.name || template.name).slice(0, 200), input.created_by, input.signing_order, input.message?.trim() || null, input.locale,
        input.source, template.blob_id, template.sha256, j(template.pages), j(roles), j(template.fields.filter((f) => byRole.has(f.role))), input.expires_at ?? null],
    );
    for (const m of submitters) {
      const s = m.signer;
      await q.query(
        `insert into submitters (id, submission_id, role_id, position, name, email, phone, locale, slug, auth_method, access_code, require_id)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
        [m.id, id, m.role_id, m.position, s.name.trim().slice(0, 120), s.email?.trim().toLowerCase() || null, s.phone?.trim() || null, s.locale, m.slug,
          s.auth_method, s.auth_method === 'access_code' ? s.access_code : null, !!s.require_id],
      );
    }
    await logEvent(q, id, null, 'created', { actor: input.actor }, req);
  });
  void fireWebhook('submission.created', { id, name: input.name || template.name, template_id: template.id, source: input.source });
  return { id, submitters: submitters.map(({ id, slug, role_id }) => ({ id, slug, role_id })) };
}

export async function loadSubmission(id: string): Promise<{ sub: SubmissionRow; submitters: SubmitterRow[] } | null> {
  const sub = (await db.query<SubmissionRow>('select * from submissions where id=$1', [id]))[0];
  if (!sub) return null;
  const submitters = await db.query<SubmitterRow>('select * from submitters where submission_id=$1 order by position', [id]);
  return { sub, submitters };
}

/** The document as it currently stands: values of everyone who has already signed are drawn in. */
export async function currentPdf(sub: SubmissionRow, submitters: SubmitterRow[]): Promise<Buffer> {
  const blob = await getBlob(sub.blob_id);
  if (!blob) throw new HttpError(404, 'not_found');
  const valuesByRole: Record<string, Values> = {};
  for (const m of submitters) if (m.status === 'completed') valuesByRole[m.role_id] = m.field_values;
  return Buffer.from(await buildFilledPdf(blob.data, sub.fields, valuesByRole));
}

/** Emails an invitation to a signer; records it as sent. Returns false when email is not possible. */
export async function emailInvite(sub: SubmissionRow, m: SubmitterRow, baseUrl: string, req?: Request): Promise<boolean> {
  const settings = await getSettings();
  if (!m.email || !emailConfigured(settings)) return false;
  await sendInviteEmail({ to: m.email, locale: m.locale, name: m.name, document: sub.name, link: signingLink(baseUrl, m.slug), custom: sub.message });
  await markSent(m, 'email', req);
  return true;
}

export async function markSent(m: SubmitterRow, channel: string, req?: Request): Promise<void> {
  const reminder = !!m.sent_at;
  await db.query(
    "update submitters set sent_at = coalesce(sent_at, now()), sent_via = coalesce(sent_via, $2), status = case when status = 'pending' then 'sent' else status end where id=$1",
    [m.id, channel],
  );
  await logEvent(db, m.submission_id, m.id, reminder ? 'reminded' : 'sent', { channel }, req);
}

/** Builds, seals and stores the completed document, then notifies everyone. Safe to call again. */
export async function finalizeSubmission(id: string, baseUrl: string): Promise<void> {
  const loaded = await loadSubmission(id);
  if (!loaded || loaded.sub.status !== 'completed' || loaded.sub.final_blob_id) return;
  const { sub, submitters } = loaded;
  const settings = await getSettings();
  const sealed = await db.query("select 1 from events where submission_id=$1 and type='sealed' limit 1", [id]);
  if (!sealed.length) await logEvent(db, id, null, 'sealed');
  const events = await db.query<any>('select type, created_at, submitter_id, data, ip from events where submission_id=$1 order by id', [id]);
  const creator = sub.created_by ? (await db.query('select name, email from users where id=$1', [sub.created_by]))[0] : null;
  const blob = await getBlob(sub.blob_id);
  if (!blob) throw new Error(`document blob missing for ${id}`);
  const ctx: FinalContext = {
    locale: sub.locale,
    orgName: settings.org_name,
    timezone: settings.timezone,
    verifyUrl: `${baseUrl}/verify/${sub.id}`,
    submission: {
      id: sub.id, name: sub.name, original_sha256: sub.original_sha256, created_at: sub.created_at,
      completed_at: sub.completed_at ?? new Date(),
      sender: creator ? `${creator.name} (${creator.email})` : settings.org_name,
    },
    roles: sub.roles,
    fields: sub.fields,
    signers: submitters.map((m) => ({
      id: m.id, role_id: m.role_id, name: m.name, email: m.email, phone: m.phone, id_number: m.id_number,
      auth_method: m.auth_method, sent_via: m.sent_via, opened_at: m.opened_at, consent_at: m.consent_at,
      completed_at: m.completed_at, ip: m.ip, user_agent: m.user_agent, values: m.field_values, device_signature: m.device_signature,
    })),
    events,
  };
  const pdf = await buildFinalPdf(blob.data, ctx);
  await db.tx(async (q) => {
    const stored = await putBlob(q, pdf, 'application/pdf');
    await q.query('update submissions set final_blob_id=$1, final_sha256=$2 where id=$3 and final_blob_id is null', [stored.id, stored.sha256, id]);
  });
  void fireWebhook('submission.completed', { id, name: sub.name, download_url: `${baseUrl}/api/submissions/${id}/download` });

  if (emailConfigured(settings) && pdf.length < 15 * 1024 * 1024) {
    const filename = `${sub.name.replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'document'}.pdf`;
    const recipients: { to: string; locale: Locale; name: string }[] = submitters
      .filter((m) => m.email).map((m) => ({ to: m.email!, locale: m.locale, name: m.name }));
    if (creator?.email && !recipients.some((r) => r.to === creator.email)) recipients.push({ to: creator.email, locale: sub.locale, name: creator.name });
    for (const r of recipients) {
      sendMail({
        to: r.to, locale: r.locale,
        subject: st(r.locale, 'email.completed_subject', { document: sub.name }),
        greeting: st(r.locale, 'email.greeting', { name: r.name }),
        body: st(r.locale, 'email.completed_body', { document: sub.name }),
        attachments: [{ filename, content: pdf, contentType: 'application/pdf' }],
      }, settings).catch((e) => console.warn(`[mail] completion copy to ${r.to} failed: ${e.message}`));
    }
  }
}
