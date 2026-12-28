import crypto from 'node:crypto';
import QRCode from 'qrcode';
import { PDFDocument, PDFPage, degrees, rgb, type PDFImage } from 'pdf-lib';
import type { DeviceSignature, Field, Locale, PageInfo, Role, Values } from '../../shared/types';
import { isRtl, st, type ServerKey } from '../../shared/i18n';
import { formatDateValue, isEmptyValue } from '../../shared/util';
import { drawLine, drawParagraph, embedFonts, measureText, wrapText, type Fonts } from './text';
import { sealPdf } from './seal';

export class PdfError extends Error {
  constructor(public code: 'encrypted' | 'invalid') { super(code); }
}

const dataUrlBytes = (url: string) => Buffer.from(url.slice(url.indexOf(',') + 1), 'base64');

async function embedDataUrl(doc: PDFDocument, url: string): Promise<PDFImage> {
  return url.startsWith('data:image/jpeg') ? doc.embedJpg(dataUrlBytes(url)) : doc.embedPng(dataUrlBytes(url));
}

/**
 * Validates an uploaded PDF and returns bytes whose pages are all unrotated, so that field
 * coordinates on screen map directly to page coordinates. Rotated pages are redrawn upright.
 */
export async function normalizePdf(input: Uint8Array): Promise<{ bytes: Uint8Array; pages: PageInfo[] }> {
  let src: PDFDocument;
  try {
    src = await PDFDocument.load(input);
  } catch (e: any) {
    throw new PdfError(/encrypt/i.test(String(e?.message)) ? 'encrypted' : 'invalid');
  }
  const srcPages = src.getPages();
  if (!srcPages.length) throw new PdfError('invalid');
  const rotation = (p: PDFPage) => (((p.getRotation().angle % 360) + 360) % 360);
  let bytes = input;
  let doc = src;
  if (srcPages.some((p) => rotation(p) !== 0)) {
    const out = await PDFDocument.create();
    for (let i = 0; i < srcPages.length; i++) {
      const page = srcPages[i];
      const rot = rotation(page);
      if (rot === 0) {
        const [copy] = await out.copyPages(src, [i]);
        out.addPage(copy);
        continue;
      }
      const box = page.getCropBox();
      const emb = await out.embedPage(page, { left: box.x, bottom: box.y, right: box.x + box.width, top: box.y + box.height });
      const { width: w, height: h } = box;
      if (rot === 90) out.addPage([h, w]).drawPage(emb, { x: 0, y: w, rotate: degrees(-90) });
      else if (rot === 180) out.addPage([w, h]).drawPage(emb, { x: w, y: h, rotate: degrees(180) });
      else out.addPage([h, w]).drawPage(emb, { x: h, y: 0, rotate: degrees(90) });
    }
    bytes = await out.save();
    doc = out;
  }
  const pages = doc.getPages().map((p) => {
    const b = p.getCropBox();
    return { width: Math.round(b.width * 100) / 100, height: Math.round(b.height * 100) / 100 };
  });
  return { bytes, pages };
}

export async function imageToPdf(image: Uint8Array, mime: string): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const img = mime === 'image/png' ? await doc.embedPng(image) : await doc.embedJpg(image);
  // Fit onto A4 with a margin, keeping the aspect ratio.
  const A4 = { w: 595.28, h: 841.89 };
  const landscape = img.width > img.height;
  const pw = landscape ? A4.h : A4.w, ph = landscape ? A4.w : A4.h;
  const scale = Math.min((pw - 40) / img.width, (ph - 40) / img.height, 1);
  const w = img.width * scale, h = img.height * scale;
  doc.addPage([pw, ph]).drawImage(img, { x: (pw - w) / 2, y: (ph - h) / 2, width: w, height: h });
  return doc.save();
}

/** Draws every non-empty field value onto the document. */
async function drawFields(doc: PDFDocument, fonts: Fonts, fields: Field[], valuesByRole: Record<string, Values>): Promise<void> {
  const pages = doc.getPages();
  const images = new Map<string, PDFImage>();
  for (const f of fields) {
    const value = valuesByRole[f.role]?.[f.id];
    const page = pages[f.page];
    if (!page || isEmptyValue(value)) continue;
    const crop = page.getCropBox();
    const box = {
      x: crop.x + f.x * crop.width,
      y: crop.y + crop.height - (f.y + f.h) * crop.height,
      w: f.w * crop.width,
      h: f.h * crop.height,
    };
    if (f.type === 'signature' || f.type === 'initials' || f.type === 'image') {
      const url = String(value);
      let img = images.get(url);
      if (!img) { img = await embedDataUrl(doc, url); images.set(url, img); }
      const scale = Math.min(box.w / img.width, box.h / img.height);
      const w = img.width * scale, h = img.height * scale;
      page.drawImage(img, { x: box.x + (box.w - w) / 2, y: box.y + (box.h - h) / 2, width: w, height: h });
    } else if (f.type === 'checkbox') {
      const s = Math.min(box.w, box.h);
      const ox = box.x + (box.w - s) / 2, oy = box.y + (box.h - s) / 2;
      const t = Math.max(0.9, s * 0.11);
      page.drawLine({ start: { x: ox + s * 0.18, y: oy + s * 0.5 }, end: { x: ox + s * 0.42, y: oy + s * 0.24 }, thickness: t, color: rgb(0.07, 0.07, 0.1) });
      page.drawLine({ start: { x: ox + s * 0.42, y: oy + s * 0.24 }, end: { x: ox + s * 0.84, y: oy + s * 0.78 }, thickness: t, color: rgb(0.07, 0.07, 0.1) });
    } else {
      const text = f.type === 'date' ? formatDateValue(String(value)) : String(value);
      const pad = 2;
      const width = Math.max(4, box.w - pad * 2);
      let size = Math.min(11, Math.max(6, box.h * 0.6));
      const multiline = box.h >= size * 2.6 || text.includes('\n');
      if (multiline) {
        while (size > 6 && wrapText(text, fonts, { size }, width).length * size * 1.3 > box.h - pad) size -= 0.5;
        drawParagraph(page, text, fonts, { x: box.x + pad, y: box.y + box.h - pad - size * 0.85, size, width, lineHeight: size * 1.3 });
      } else {
        while (size > 5 && measureText(text, fonts, { size }) > width) size -= 0.5;
        drawLine(page, text, fonts, { x: box.x + pad, y: box.y + (box.h - size) / 2 + size * 0.22, size, width });
      }
    }
  }
}

/** The document with the given values drawn in; used for previews and in-progress downloads. */
export async function buildFilledPdf(pdf: Uint8Array, fields: Field[], valuesByRole: Record<string, Values>): Promise<Uint8Array> {
  if (!fields.some((f) => !isEmptyValue(valuesByRole[f.role]?.[f.id]))) return pdf;
  const doc = await PDFDocument.load(pdf);
  const fonts = await embedFonts(doc);
  await drawFields(doc, fonts, fields, valuesByRole);
  return doc.save();
}

export interface AuditSigner {
  id: string;
  role_id: string;
  name: string;
  email: string | null;
  phone: string | null;
  id_number: string | null;
  auth_method: string;
  sent_via: string | null;
  opened_at: Date | null;
  consent_at: Date | null;
  completed_at: Date | null;
  ip: string | null;
  user_agent: string | null;
  values: Values;
  device_signature: DeviceSignature | null;
}

export interface AuditEvent { type: string; created_at: Date; submitter_id: string | null; data: Record<string, any>; ip: string | null }

export interface FinalContext {
  locale: Locale;
  orgName: string;
  timezone: string;
  verifyUrl: string;
  submission: { id: string; name: string; original_sha256: string; created_at: Date; completed_at: Date; sender: string };
  roles: Role[];
  fields: Field[];
  signers: AuditSigner[];
  events: AuditEvent[];
}

export function formatTime(d: Date | null | undefined, timezone: string): string {
  if (!d) return '—';
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false, timeZoneName: 'shortOffset',
    }).formatToParts(d).map((p) => [p.type, p.value]),
  );
  return `${parts.day}/${parts.month}/${parts.year} ${parts.hour}:${parts.minute}:${parts.second} ${parts.timeZoneName}`;
}

export function describeDevice(ua: string | null): string {
  if (!ua) return '—';
  const os = /iPhone|iPad/.test(ua) ? 'iOS' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows'
    : /Mac OS X/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : '';
  const browser = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /SamsungBrowser/.test(ua) ? 'Samsung Internet'
    : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : '';
  return [browser, os].filter(Boolean).join(' / ') || ua.slice(0, 60);
}

/** RFC 7638 thumbprint of the signer's public key. */
export function keyThumbprint(jwk: JsonWebKey): string {
  const canonical = JSON.stringify({ crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y });
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

export function describeEvent(locale: Locale, e: AuditEvent, nameOf: (id: string | null) => string): string {
  const key = `event.${e.type}` as ServerKey;
  const channel = e.data?.channel ? st(locale, `channel.${e.data.channel}` as ServerKey) : '';
  return st(locale, key, {
    name: e.data?.actor ?? nameOf(e.submitter_id),
    channel,
    reason: e.data?.reason || '—',
  });
}

const INK = rgb(0.09, 0.11, 0.16);
const MUTED = rgb(0.42, 0.45, 0.52);
const LINE = rgb(0.87, 0.89, 0.92);
const ACCENT = rgb(0.06, 0.36, 0.34);
const TINT = rgb(0.955, 0.972, 0.968);

async function appendAudit(doc: PDFDocument, fonts: Fonts, ctx: FinalContext): Promise<void> {
  const L = ctx.locale;
  const rtl = isRtl(L);
  const dir = rtl ? 'rtl' : 'ltr';
  const W = 595.28, H = 841.89, M = 44;
  const CW = W - M * 2;
  const LABEL_W = 132;
  const auditPages: PDFPage[] = [];
  let page!: PDFPage;
  let y = 0;

  const newPage = () => {
    page = doc.addPage([W, H]);
    auditPages.push(page);
    page.drawRectangle({ x: 0, y: H - 6, width: W, height: 6, color: ACCENT });
    y = H - 46;
  };
  const ensure = (space: number) => { if (y - space < 64) newPage(); };
  const label = (text: string, yy: number, x = M, width = CW) =>
    drawLine(page, text, fonts, { x, y: yy, size: 8.5, color: MUTED, width, dir, align: 'start' });

  const section = (title: string) => {
    ensure(60);
    y -= 10;
    drawLine(page, title, fonts, { x: M, y, size: 11.5, bold: true, color: ACCENT, width: CW, dir, align: 'start' });
    y -= 7;
    page.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: 0.7, color: LINE });
    y -= 16;
  };

  /** A label / value row inside the horizontal span [x, x + width]. */
  const row = (name: string, value: string, x = M, width = CW) => {
    const valueW = width - LABEL_W - 8;
    const lines = wrapText(value || '—', fonts, { size: 9 }, valueW);
    ensure(lines.length * 12.5 + 4);
    label(name, y, rtl ? x + width - LABEL_W : x, LABEL_W);
    for (const line of lines) {
      drawLine(page, line, fonts, { x: rtl ? x : x + LABEL_W + 8, y, size: 9, color: INK, width: valueW, align: rtl ? 'right' : 'left' });
      y -= 12.5;
    }
    y -= 2.5;
  };

  newPage();
  drawLine(page, ctx.orgName, fonts, { x: M, y, size: 9.5, bold: true, color: MUTED, width: CW, dir, align: 'start' });
  y -= 30;
  drawLine(page, st(L, 'audit.title'), fonts, { x: M, y, size: 22, bold: true, color: INK, width: CW, dir, align: 'start' });
  y -= 18;
  drawLine(page, st(L, 'audit.subtitle'), fonts, { x: M, y, size: 10, color: MUTED, width: CW, dir, align: 'start' });
  y -= 14;

  const s = ctx.submission;
  section(st(L, 'audit.document'));
  row(st(L, 'audit.doc_name'), s.name);
  row(st(L, 'audit.doc_id'), s.id);
  row(st(L, 'audit.doc_hash'), s.original_sha256);
  row(st(L, 'audit.sent_by'), s.sender);
  row(st(L, 'audit.created'), formatTime(s.created_at, ctx.timezone));
  row(st(L, 'audit.completed'), formatTime(s.completed_at, ctx.timezone));

  section(st(L, 'audit.signers'));
  const SIG_W = 150, SIG_H = 62;
  for (const signer of ctx.signers) {
    ensure(170);
    const role = ctx.roles.find((r) => r.id === signer.role_id)?.name ?? '';
    const top = y + 4;
    const heading = ctx.roles.length > 1 && role ? `${signer.name}  ·  ${role}` : signer.name;
    drawLine(page, heading, fonts, { x: M, y, size: 11, bold: true, color: INK, width: CW, dir, align: 'start' });
    y -= 18;
    const sigField = ctx.fields.find((f) => f.role === signer.role_id && f.type === 'signature' && !isEmptyValue(signer.values[f.id]))
      ?? ctx.fields.find((f) => f.role === signer.role_id && f.type === 'initials' && !isEmptyValue(signer.values[f.id]));
    const textX = rtl && sigField ? M + SIG_W + 14 : M;
    const textW = sigField ? CW - SIG_W - 14 : CW;
    if (sigField) {
      const bx = rtl ? M : W - M - SIG_W;
      const by = y - SIG_H + 10;
      page.drawRectangle({ x: bx, y: by, width: SIG_W, height: SIG_H, color: TINT, borderColor: LINE, borderWidth: 0.7 });
      const img = await embedDataUrl(doc, String(signer.values[sigField.id]));
      const scale = Math.min((SIG_W - 16) / img.width, (SIG_H - 12) / img.height);
      const w = img.width * scale, h = img.height * scale;
      page.drawImage(img, { x: bx + (SIG_W - w) / 2, y: by + (SIG_H - h) / 2, width: w, height: h });
    }
    const startY = y;
    if (signer.phone) row(st(L, 'audit.phone'), signer.phone, textX, textW);
    if (signer.email) row(st(L, 'audit.email'), signer.email, textX, textW);
    if (signer.id_number) row(st(L, 'audit.id_number'), signer.id_number, textX, textW);
    row(st(L, 'audit.identity_check'), st(L, `auth.${signer.auth_method}` as ServerKey), textX, textW);
    if (signer.sent_via) row(st(L, 'audit.sent_via'), st(L, `channel.${signer.sent_via}` as ServerKey), textX, textW);
    row(st(L, 'audit.viewed'), formatTime(signer.opened_at, ctx.timezone), textX, textW);
    row(st(L, 'audit.consent'), formatTime(signer.consent_at, ctx.timezone), textX, textW);
    row(st(L, 'audit.signed'), formatTime(signer.completed_at, ctx.timezone), textX, textW);
    row(st(L, 'audit.ip'), signer.ip ?? '—', textX, textW);
    row(st(L, 'audit.device'), describeDevice(signer.user_agent), textX, textW);
    if (signer.device_signature) {
      row(st(L, 'audit.signature_key'), `ECDSA P-256 · ${keyThumbprint(signer.device_signature.public_key).slice(0, 40)}`, textX, textW);
    }
    // Keep clear of the signature box when the detail rows are short.
    if (sigField && page === auditPages[auditPages.length - 1]) y = Math.min(y, startY - SIG_H + 2);
    void top;
    y -= 8;
    page.drawLine({ start: { x: M, y: y + 6 }, end: { x: W - M, y: y + 6 }, thickness: 0.5, color: LINE });
    y -= 10;
  }

  section(st(L, 'audit.events'));
  const nameOf = (id: string | null) => ctx.signers.find((x) => x.id === id)?.name ?? '';
  const TIME_W = 150;
  for (const e of ctx.events) {
    const text = describeEvent(L, e, nameOf);
    const lines = wrapText(text, fonts, { size: 9 }, CW - TIME_W - 8);
    ensure(lines.length * 12.5 + 4);
    drawLine(page, formatTime(e.created_at, ctx.timezone), fonts, {
      x: rtl ? W - M - TIME_W : M, y, size: 8.5, color: MUTED, width: TIME_W, align: rtl ? 'right' : 'left',
    });
    for (const line of lines) {
      drawLine(page, line, fonts, { x: rtl ? M : M + TIME_W + 8, y, size: 9, color: INK, width: CW - TIME_W - 8, dir, align: 'start' });
      y -= 12.5;
    }
    y -= 3;
  }

  section(st(L, 'audit.legal_title'));
  const legalLines = wrapText(st(L, 'audit.legal'), fonts, { size: 9 }, CW);
  ensure(legalLines.length * 13.5 + 80);
  y = drawParagraph(page, st(L, 'audit.legal'), fonts, { x: M, y, size: 9, color: INK, width: CW, dir, lineHeight: 13.5 });

  // Verification block with QR code.
  ensure(84);
  y -= 10;
  const qr = await doc.embedPng(await QRCode.toBuffer(ctx.verifyUrl, { type: 'png', margin: 0, width: 240, errorCorrectionLevel: 'M' }));
  const QR = 58;
  const boxH = QR + 20;
  page.drawRectangle({ x: M, y: y - boxH, width: CW, height: boxH, color: TINT, borderColor: LINE, borderWidth: 0.7 });
  page.drawImage(qr, { x: rtl ? W - M - QR - 10 : M + 10, y: y - boxH + 10, width: QR, height: QR });
  drawParagraph(page, st(L, 'audit.verify', { url: ctx.verifyUrl }), fonts, {
    x: rtl ? M + 12 : M + QR + 24, y: y - 30, size: 9, color: INK, width: CW - QR - 36, dir, lineHeight: 13.5,
  });

  auditPages.forEach((p, i) => {
    drawLine(p, `${ctx.orgName}  ·  ${s.id}`, fonts, { x: M, y: 30, size: 7.5, color: MUTED, width: CW, align: rtl ? 'right' : 'left' });
    drawLine(p, st(L, 'audit.page', { n: i + 1, total: auditPages.length }), fonts, { x: M, y: 30, size: 7.5, color: MUTED, width: CW, dir, align: 'end' });
  });
}

/** Completed document: values drawn in, signature certificate appended, digitally sealed. */
export async function buildFinalPdf(pdf: Uint8Array, ctx: FinalContext): Promise<Buffer> {
  const doc = await PDFDocument.load(pdf);
  const fonts = await embedFonts(doc);
  const valuesByRole: Record<string, Values> = {};
  for (const signer of ctx.signers) valuesByRole[signer.role_id] = signer.values;
  await drawFields(doc, fonts, ctx.fields, valuesByRole);
  await appendAudit(doc, fonts, ctx);
  doc.setTitle(ctx.submission.name);
  doc.setProducer(ctx.orgName);
  doc.setCreator(ctx.orgName);
  doc.setModificationDate(ctx.submission.completed_at);
  return sealPdf(doc, { orgName: ctx.orgName, reason: st(ctx.locale, 'audit.seal_reason') });
}
