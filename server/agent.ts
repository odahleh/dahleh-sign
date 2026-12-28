/**
 * The agent-facing surface: a small set of operations designed to be called by AI agents and
 * scripts, exposed both as REST (/api/v1) and as MCP tools (/mcp). One call uploads a document,
 * places the fields and returns ready-to-share signing links.
 */
import type { Request } from 'express';
import { z } from 'zod';
import { FIELD_DEFAULTS, FIELD_TYPES, LOCALES, type Field, type FieldType, type Locale, type PageInfo, type Role } from '../shared/types';
import { isValidEmail } from '../shared/util';
import { db, getBlob, putBlob, randomId } from './db';
import { hmacHex, safeEqual } from './crypto';
import { HttpError, bad, baseUrlOf, notFound } from './http';
import type { User } from './auth';
import { getOrCreateSecret, getSettings } from './settings';
import { emailConfigured, fireWebhook, shareInfo } from './notify';
import { PdfError, imageToPdf, normalizePdf } from './pdf/render';
import { appendSignaturePage, findAnchors, placeAtAnchor, textToPdf } from './pdf/compose';
import { createSubmission, emailInvite, expireOverdue, loadSubmission, logEvent } from './core';

const locale = z.enum(LOCALES as [string, ...string[]]) as unknown as z.ZodType<Locale>;

const signerInput = z.object({
  name: z.string().trim().max(120).default('').describe("Signer's full name. Used in the invitation message and on the signature certificate."),
  phone: z.string().trim().max(30).optional().describe('Mobile number, local (054-1234567) or international (+972541234567). Enables a direct WhatsApp link.'),
  email: z.string().trim().max(200).optional().describe('Email address. Optional.'),
  locale: locale.optional().describe('Language of the invitation message and signing page for this signer: en, he or ar.'),
  role: z.string().trim().max(60).optional().describe('Label for this party, e.g. "Tenant". With template_id it selects the template role of that name.'),
  auth_method: z.enum(['none', 'access_code', 'email_otp']).optional().describe('Extra identity check before the document opens. Default none (personal link only).'),
  access_code: z.string().trim().min(4).max(40).optional().describe('Required when auth_method is access_code. Give it to the signer through a different channel than the link.'),
  require_id: z.boolean().optional().describe('Ask the signer for their 9-digit ID number (check digit validated) before signing.'),
});

const fieldInput = z.object({
  type: z.enum(FIELD_TYPES as [string, ...string[]]).describe('signature, initials, name, text, date, id_number, phone, checkbox, select or image.'),
  signer: z.number().int().min(0).max(9).default(0).describe('Index into signers (0 = first signer).'),
  required: z.boolean().default(true),
  label: z.string().trim().max(80).optional().describe('Hint shown to the signer.'),
  options: z.array(z.string().trim().min(1).max(80)).max(30).optional().describe('Choices for a select field.'),
  anchor: z.string().min(1).max(200).optional().describe('Text that appears in the document; the field is placed relative to it. Preferred over coordinates.'),
  occurrence: z.number().int().min(0).max(100).default(1).describe('Which match of the anchor to use (1 = first). 0 places a field at every match.'),
  placement: z.enum(['right', 'left', 'below', 'above', 'over']).default('right').describe('Where the field goes relative to the anchor text.'),
  page: z.number().int().optional().describe('1-based page number for coordinate placement; negative counts from the end (-1 = last page).'),
  x: z.number().min(-1).max(1).optional().describe('Left edge as a fraction of page width (0-1). With an anchor: horizontal offset instead (may be negative).'),
  y: z.number().min(-1).max(1).optional().describe('Top edge as a fraction of page height (0-1), measured from the top. With an anchor: vertical offset.'),
  width: z.number().min(0.005).max(1).optional().describe('Width as a fraction of page width. Defaults to a sensible size for the field type.'),
  height: z.number().min(0.005).max(1).optional().describe('Height as a fraction of page height.'),
});

export const sendInput = z.object({
  name: z.string().trim().min(1).max(200).optional().describe('Document title shown to signers. Defaults to the file or template name.'),
  file_base64: z.string().max(40_000_000).optional().describe('The document as base64: PDF, PNG or JPEG. Provide exactly one of file_base64, text or template_id.'),
  text: z.string().max(200_000).optional().describe('Document body as plain text; it is rendered to PDF. Lines starting with "# " or "## " become headings. Hebrew and Arabic are supported.'),
  template_id: z.string().optional().describe('Send a saved template instead of a new document (see list_templates).'),
  signers: z.array(signerInput).min(1).max(10).describe('The people who must sign, in signing order.'),
  fields: z.array(fieldInput).max(200).optional().describe('Where signers fill things in. Omit to have a signature page appended automatically, with a signature and date line per signer. Not used with template_id.'),
  signing_order: z.enum(['parallel', 'sequential']).default('parallel').describe('sequential: each signer can sign only after the previous one.'),
  message: z.string().trim().max(1000).optional().describe('Custom invitation text. Defaults to a standard message in the signer language. The link is always appended.'),
  locale: locale.optional().describe('Language of the signature certificate and auto-generated signature page. Defaults to the first signer language.'),
  expires_in_days: z.number().int().min(1).max(365).optional(),
  send_email: z.boolean().default(false).describe('Email the invitation to signers that have an email address (requires email to be configured on the server).'),
});
export type SendInput = z.infer<typeof sendInput>;

async function downloadSignature(id: string, exp: number): Promise<string> {
  return hmacHex(await getOrCreateSecret('download'), `download:${id}:${exp}`);
}

/** A time-limited link that downloads the document without further authentication. */
export async function signedDownloadUrl(baseUrl: string, id: string, ttlSeconds = 24 * 3600): Promise<string> {
  const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
  return `${baseUrl}/api/v1/documents/${id}/download?expires=${exp}&signature=${await downloadSignature(id, exp)}`;
}

export async function checkSignedDownload(id: string, expires: unknown, signature: unknown): Promise<boolean> {
  const exp = Number(expires);
  if (!Number.isFinite(exp) || exp < Date.now() / 1000 || typeof signature !== 'string') return false;
  return safeEqual(signature, await downloadSignature(id, exp));
}

/** Compact, self-explanatory description of a document for agents. */
export async function documentView(id: string, baseUrl: string) {
  await expireOverdue();
  const loaded = await loadSubmission(id);
  if (!loaded) throw notFound();
  const { sub, submitters } = loaded;
  const settings = await getSettings();
  const open = sub.status === 'pending';
  return {
    id: sub.id,
    name: sub.name,
    status: sub.status,
    signing_order: sub.signing_order,
    created_at: sub.created_at,
    completed_at: sub.completed_at,
    expires_at: sub.expires_at,
    manage_url: `${baseUrl}/submissions/${sub.id}`,
    download_url: await signedDownloadUrl(baseUrl, sub.id),
    download_note: sub.status === 'completed'
      ? 'download_url returns the signed, sealed PDF including the signature certificate. The link is valid for 24 hours.'
      : 'download_url returns the document as signed so far. The sealed final PDF is available once status is completed.',
    signers: submitters.map((m) => {
      const pending = open && m.status !== 'completed' && m.status !== 'declined';
      const share = pending
        ? shareInfo({ baseUrl, slug: m.slug, locale: m.locale, name: m.name, phone: m.phone, email: m.email, document: sub.name, settings, custom: sub.message, reminder: !!m.sent_at })
        : null;
      return {
        name: m.name, role: sub.roles.find((r) => r.id === m.role_id)?.name ?? '', phone: m.phone, email: m.email, locale: m.locale,
        status: m.status,
        sent_via: m.sent_via, opened_at: m.opened_at, signed_at: m.completed_at, decline_reason: m.decline_reason,
        ...(share ? { signing_url: share.link, message: share.message, whatsapp_url: share.whatsapp_url, sms_url: share.sms_url, mailto_url: share.mailto_url } : {}),
        ...(pending && m.access_code ? { access_code: m.access_code } : {}),
      };
    }),
    next_step: open
      ? 'Deliver each pending signer their signing_url: send `message` yourself, or have the user open `whatsapp_url` to send it from WhatsApp. Then poll this document until status is completed.'
      : undefined,
  };
}

function decodeFile(b64: string): Buffer {
  const cleaned = b64.replace(/^data:[^,]*,/, '').replace(/\s+/g, '');
  if (!/^[A-Za-z0-9+/_-]*=*$/.test(cleaned)) throw bad('invalid_file', 'file_base64 is not valid base64');
  return Buffer.from(cleaned, 'base64');
}

export async function toPdf(file: Buffer): Promise<Uint8Array> {
  const head = file.subarray(0, 1024).toString('latin1');
  if (head.includes('%PDF-')) return file;
  if (file[0] === 0x89 && head.slice(1, 4) === 'PNG') return imageToPdf(file, 'image/png');
  if (file[0] === 0xff && file[1] === 0xd8) return imageToPdf(file, 'image/jpeg');
  throw bad('unsupported_file', 'Only PDF, PNG and JPEG files are supported');
}

/** Upload (or pick) a document, place fields, create the signing request and return share links. */
export async function sendDocument(input: SendInput, user: User, req: Request, uploaded?: { buffer: Buffer; filename: string }) {
  const settings = await getSettings();
  const baseUrl = baseUrlOf(req);
  const sources = [input.file_base64 || uploaded, input.text, input.template_id].filter(Boolean).length;
  if (sources !== 1) throw bad('invalid_input', 'Provide exactly one of: a file (file_base64), text, or template_id');
  for (const s of input.signers) {
    if (s.email && !isValidEmail(s.email)) throw bad('invalid_input', `Invalid email address: ${s.email}`);
  }
  const docLocale: Locale = input.locale ?? input.signers[0].locale ?? settings.default_locale;
  const common = {
    created_by: user.id, actor: user.name, signing_order: input.signing_order, message: input.message, locale: docLocale,
    source: 'api' as const, expires_at: input.expires_in_days ? new Date(Date.now() + input.expires_in_days * 86400e3) : null,
  };
  const signerBase = (s: SendInput['signers'][number]) => ({
    name: s.name, phone: s.phone || null, email: s.email?.toLowerCase() || null, locale: s.locale ?? docLocale,
    auth_method: s.auth_method ?? 'none', access_code: s.access_code ?? null, require_id: !!s.require_id,
  });

  let created: Awaited<ReturnType<typeof createSubmission>>;
  if (input.template_id) {
    if (input.fields?.length) throw bad('invalid_input', 'fields cannot be combined with template_id; the template defines them');
    const t = (await db.query('select * from templates where id=$1 and archived_at is null', [input.template_id]))[0];
    if (!t) throw new HttpError(404, 'not_found', 'Template not found');
    const roles: Role[] = t.roles.filter((r: Role) => t.fields.some((f: Field) => f.role === r.id));
    if (input.signers.length !== roles.length) {
      throw bad('invalid_input', `This template needs ${roles.length} signer(s): ${roles.map((r) => r.name).join(', ')}`);
    }
    const free = [...roles];
    const signers = input.signers.map((s) => {
      const i = s.role ? free.findIndex((r) => r.name.toLowerCase() === s.role!.toLowerCase()) : -1;
      const role = free.splice(i >= 0 ? i : 0, 1)[0];
      return { ...signerBase(s), role_id: role.id };
    });
    created = await createSubmission({ ...common, template: t, name: input.name, signers }, req);
  } else {
    let raw: Uint8Array;
    if (input.text) raw = await textToPdf(input.text);
    else raw = await toPdf(uploaded ? uploaded.buffer : decodeFile(input.file_base64!)).catch((e) => { if (e instanceof HttpError) throw e; throw bad('invalid_file', 'The file could not be read'); });
    let normalized: { bytes: Uint8Array; pages: PageInfo[] };
    try {
      normalized = await normalizePdf(raw);
    } catch (e) {
      if (e instanceof PdfError) throw bad(e.code === 'encrypted' ? 'pdf_encrypted' : 'invalid_file', e.code === 'encrypted' ? 'The PDF is password-protected. Remove the password and try again.' : 'The file is not a readable PDF');
      throw e;
    }
    const roles: Role[] = input.signers.map((s, i) => ({ id: `r${i + 1}`, name: s.role || s.name || `Signer ${i + 1}` }));
    let { bytes, pages } = normalized;
    let fields: Field[] = [];
    if (input.fields?.length) {
      const anchors = [...new Set(input.fields.map((f) => f.anchor).filter((a): a is string => !!a))];
      const hits = anchors.length ? await findAnchors(bytes, anchors) : new Map();
      const missing = anchors.filter((a) => !hits.get(a)?.length);
      if (missing.length) {
        throw new HttpError(422, 'anchor_not_found', `Anchor text not found in the document: ${missing.map((a) => `"${a}"`).join(', ')}. Check the exact wording, use page/x/y coordinates, or omit fields to append a signature page.`, { missing });
      }
      for (const f of input.fields) {
        if (f.signer >= roles.length) throw bad('invalid_input', `Field refers to signer ${f.signer} but only ${roles.length} signer(s) were given`);
        const type = f.type as FieldType;
        if (type === 'select' && !f.options?.length) throw bad('invalid_input', 'A select field needs options');
        const base = { type, role: roles[f.signer].id, required: f.required, label: f.label, options: f.options };
        if (f.anchor) {
          const all = hits.get(f.anchor)!;
          const chosen = f.occurrence === 0 ? all : [all[f.occurrence - 1]];
          if (!chosen[0]) throw new HttpError(422, 'anchor_not_found', `"${f.anchor}" appears only ${all.length} time(s); occurrence ${f.occurrence} does not exist`);
          for (const hit of chosen) {
            fields.push({ id: randomId(8), ...base, page: hit.page, ...placeAtAnchor(hit, type, f.placement, { w: f.width, h: f.height }, { x: f.x ?? 0, y: f.y ?? 0 }) });
          }
        } else {
          if (f.page === undefined || f.x === undefined || f.y === undefined) throw bad('invalid_input', 'Each field needs either an anchor, or page, x and y');
          const page = f.page < 0 ? pages.length + f.page : f.page - 1;
          if (page < 0 || page >= pages.length || f.x < 0 || f.y < 0) throw bad('invalid_input', `Field position is outside the document (${pages.length} page(s))`);
          const w = Math.min(f.width ?? FIELD_DEFAULTS[type].w, 1 - f.x), h = Math.min(f.height ?? FIELD_DEFAULTS[type].h, 1 - f.y);
          fields.push({ id: randomId(8), ...base, page, x: f.x, y: f.y, w, h });
        }
      }
      const unused = roles.filter((r) => !fields.some((f) => f.role === r.id));
      if (unused.length) throw bad('invalid_input', `No fields were given for: ${unused.map((r) => r.name).join(', ')}. Every signer needs at least one field.`);
    } else {
      const page = await appendSignaturePage(bytes, input.signers.map((s, i) => ({ role: roles[i].id, name: s.name || roles[i].name })), docLocale, pages.length);
      bytes = page.bytes;
      fields = page.fields;
      pages = [...pages, ...page.pages];
    }
    const blob = await putBlob(db, bytes, 'application/pdf');
    const name = input.name || uploaded?.filename.replace(/\.[^.]+$/, '') || input.text?.split('\n').find((l) => l.trim())?.replace(/^#+\s*/, '').slice(0, 120) || 'Document';
    created = await createSubmission({
      ...common,
      template: { id: null, name, blob_id: blob.id, sha256: blob.sha256, pages, roles, fields },
      name,
      signers: input.signers.map((s, i) => ({ ...signerBase(s), role_id: roles[i].id })),
    }, req);
  }

  let emailed = 0;
  if (input.send_email && emailConfigured(settings)) {
    const { sub, submitters } = (await loadSubmission(created.id))!;
    for (const m of sub.signing_order === 'sequential' ? submitters.slice(0, 1) : submitters) {
      if (await emailInvite(sub, m, baseUrl, req).catch(() => false)) emailed++;
    }
  }
  const view = await documentView(created.id, baseUrl);
  return {
    ...view,
    ...(input.send_email ? { emails_sent: emailed, ...(emailConfigured(settings) ? {} : { email_note: 'Email is not configured on this server, so no invitation emails were sent. Share the links instead.' }) } : {}),
  };
}

export const listInput = z.object({
  status: z.enum(['pending', 'completed', 'declined', 'voided', 'expired']).optional(),
  search: z.string().trim().max(100).optional().describe('Matches the document name or a signer name, phone or email.'),
  limit: z.number().int().min(1).max(100).default(20),
});

export async function listDocuments(input: z.infer<typeof listInput>, baseUrl: string) {
  await expireOverdue();
  const like = input.search ? `%${input.search.replace(/[%_\\]/g, '\\$&')}%` : null;
  const rows = await db.query(
    `select s.id, s.name, s.status, s.created_at, s.completed_at,
       (select json_agg(json_build_object('name', m.name, 'status', m.status, 'phone', m.phone) order by m.position) from submitters m where m.submission_id = s.id) as signers
     from submissions s
     where ($1::text is null or s.status = $1)
       and ($2::text is null or s.name ilike $2 or exists (select 1 from submitters m where m.submission_id = s.id and (m.name ilike $2 or m.phone ilike $2 or m.email ilike $2)))
     order by s.created_at desc limit $3`,
    [input.status ?? null, like, input.limit],
  );
  return { documents: rows.map((r) => ({ ...r, manage_url: `${baseUrl}/submissions/${r.id}` })) };
}

export async function listTemplates() {
  const rows = await db.query('select id, name, pages, roles, fields from templates where archived_at is null order by updated_at desc');
  return {
    templates: rows.map((t) => ({
      id: t.id, name: t.name, page_count: t.pages.length,
      signers_needed: t.roles.filter((r: Role) => t.fields.some((f: Field) => f.role === r.id)).map((r: Role) => r.name),
      field_count: t.fields.length,
    })),
  };
}

export async function voidDocument(id: string, user: User, req: Request) {
  const updated = await db.query("update submissions set status='voided', voided_at=now() where id=$1 and status in ('pending','expired') returning id", [id]);
  if (!updated.length) {
    if (!(await loadSubmission(id))) throw notFound();
    throw bad('not_pending', 'Only documents that are still waiting for signatures can be voided');
  }
  await logEvent(db, id, null, 'voided', { actor: user.name }, req);
  void fireWebhook('submission.voided', { id });
  return documentView(id, baseUrlOf(req));
}

export async function documentFile(id: string, baseUrl: string): Promise<{ name: string; data: Buffer }> {
  const { finalizeSubmission, currentPdf } = await import('./core');
  let loaded = await loadSubmission(id);
  if (!loaded) throw notFound();
  if (loaded.sub.status === 'completed' && !loaded.sub.final_blob_id) {
    await finalizeSubmission(id, baseUrl);
    loaded = (await loadSubmission(id))!;
  }
  const data = loaded.sub.final_blob_id ? (await getBlob(loaded.sub.final_blob_id))!.data : await currentPdf(loaded.sub, loaded.submitters);
  return { name: loaded.sub.name, data };
}

// ---------- MCP tool catalogue ----------

interface Tool {
  name: string;
  title: string;
  description: string;
  schema: z.ZodType;
  readOnly: boolean;
  run(args: any, user: User, req: Request): Promise<unknown>;
}

const idInput = z.object({ id: z.string().min(1).max(40).describe('Document id returned by send_document_for_signature or list_documents.') });

export const tools: Tool[] = [
  {
    name: 'send_document_for_signature',
    title: 'Send a document for signature',
    description:
      'Creates a signing request and returns, for every signer, a personal signing link plus a ready-made WhatsApp link and invitation message ' +
      '(English, Hebrew or Arabic). Provide the document as file_base64 (PDF/PNG/JPEG), as plain text, or as a saved template_id. ' +
      'If you do not specify fields, a signature page with a signature and date line per signer is appended automatically; ' +
      'to place fields inside the document, anchor them to text that appears in it (for example anchor "Tenant signature:" with placement "below"). ' +
      'Nothing is delivered to the signer unless send_email is true: hand the signing_url / whatsapp_url to the user or send the message yourself.',
    schema: sendInput,
    readOnly: false,
    run: (args, user, req) => sendDocument(args, user, req),
  },
  {
    name: 'get_document',
    title: 'Get signing status',
    description: 'Returns the status of a document and of each signer (pending, sent, opened, completed, declined), fresh sharing links for signers who have not signed, and a 24-hour download link for the PDF.',
    schema: idInput,
    readOnly: true,
    run: (args, _user, req) => documentView(args.id, baseUrlOf(req)),
  },
  {
    name: 'list_documents',
    title: 'List documents',
    description: 'Lists recent signing requests, newest first, optionally filtered by status or a search term.',
    schema: listInput,
    readOnly: true,
    run: (args, _user, req) => listDocuments(args, baseUrlOf(req)),
  },
  {
    name: 'list_templates',
    title: 'List templates',
    description: 'Lists saved templates (documents with fields already placed) that can be sent with send_document_for_signature using template_id.',
    schema: z.object({}),
    readOnly: true,
    run: () => listTemplates(),
  },
  {
    name: 'void_document',
    title: 'Void a document',
    description: 'Cancels a document that is still waiting for signatures. Its signing links stop working. This cannot be undone.',
    schema: idInput,
    readOnly: false,
    run: (args, user, req) => voidDocument(args.id, user, req),
  },
];

export function toolSchema(schema: z.ZodType): Record<string, unknown> {
  const { $schema, ...rest } = z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }) as Record<string, unknown>;
  void $schema;
  return rest;
}
