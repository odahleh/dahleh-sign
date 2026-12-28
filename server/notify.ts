import nodemailer from 'nodemailer';
import type { Locale } from '../shared/types';
import { dirOf, st } from '../shared/i18n';
import { normalizePhone } from '../shared/util';
import { config } from './config';
import { getOrCreateSecret, getSettings, type Settings } from './settings';
import { hmacHex } from './crypto';

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export function emailConfigured(settings: Settings): boolean {
  return !!(settings.smtp?.host || config.smtpUrl || mailOutbox.capture);
}

export interface Mail {
  to: string;
  subject: string;
  locale: Locale;
  greeting: string;
  body: string;
  button?: { label: string; url: string };
  code?: string;
  attachments?: { filename: string; content: Buffer; contentType: string }[];
}

/** Hook used by tests to capture outgoing mail instead of sending it. */
export const mailOutbox: { capture: Mail[] | null } = { capture: null };

export async function sendMail(mail: Mail, settings?: Settings): Promise<void> {
  const s = settings ?? (await getSettings());
  if (mailOutbox.capture) { mailOutbox.capture.push(mail); return; }
  if (!emailConfigured(s)) throw new Error('Email is not configured');
  const transport = s.smtp?.host
    ? nodemailer.createTransport({
        host: s.smtp.host, port: s.smtp.port, secure: s.smtp.secure,
        auth: s.smtp.user ? { user: s.smtp.user, pass: s.smtp.pass } : undefined,
      })
    : nodemailer.createTransport(config.smtpUrl);
  const from = s.smtp?.from || config.smtpFrom || s.smtp?.user || 'no-reply@localhost';
  const dir = dirOf(mail.locale);
  const align = dir === 'rtl' ? 'right' : 'left';
  const html = `<!doctype html><html lang="${mail.locale}" dir="${dir}"><body style="margin:0;background:#f4f6f7;font-family:Arial,Helvetica,sans-serif;color:#171c26">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:32px 12px">
<table role="presentation" width="520" cellpadding="0" cellspacing="0" style="max-width:520px;width:100%;background:#fff;border-radius:12px;border:1px solid #e3e7ea">
<tr><td style="padding:28px 32px;text-align:${align};font-size:15px;line-height:1.6" dir="${dir}">
<div style="font-size:13px;font-weight:bold;color:#0f5c56;margin-bottom:18px">${esc(s.org_name)}</div>
<p style="margin:0 0 12px">${esc(mail.greeting)}</p>
<p style="margin:0 0 20px">${esc(mail.body)}</p>
${mail.code ? `<p style="margin:0 0 20px;font-size:28px;letter-spacing:6px;font-weight:bold" dir="ltr">${esc(mail.code)}</p>` : ''}
${mail.button ? `<p style="margin:0 0 22px"><a href="${esc(mail.button.url)}" style="display:inline-block;background:#0f5c56;color:#fff;text-decoration:none;padding:12px 22px;border-radius:8px;font-weight:bold">${esc(mail.button.label)}</a></p>
<p style="margin:0;font-size:12px;color:#6b7280">${esc(st(mail.locale, 'email.link_hint'))}<br><a href="${esc(mail.button.url)}" style="color:#0f5c56;word-break:break-all" dir="ltr">${esc(mail.button.url)}</a></p>` : ''}
</td></tr></table>
<div style="font-size:12px;color:#8a929c;margin-top:14px" dir="${dir}">${esc(st(mail.locale, 'email.footer', { org: s.org_name }))}</div>
</td></tr></table></body></html>`;
  const text = [mail.greeting, '', mail.body, mail.code ?? '', mail.button ? mail.button.url : ''].filter((l, i) => l || i === 1).join('\n');
  // The sender setting may be a bare address or "Name <address>"; a bare address is shown under the organisation's name.
  const named = /^\s*"?([^"<]*?)"?\s*<([^<>\s]+)>\s*$/.exec(from);
  const sender = named ? { name: named[1] || s.org_name, address: named[2] } : { name: s.org_name, address: from.trim() };
  await transport.sendMail({ from: sender, to: mail.to, subject: mail.subject, html, text, attachments: mail.attachments });
}

export interface ShareInfo {
  link: string;
  message: string;
  whatsapp_url: string;
  sms_url: string | null;
  mailto_url: string | null;
}

export function signingLink(baseUrl: string, slug: string): string {
  return `${baseUrl}/s/${slug}`;
}

export function inviteMessage(o: { locale: Locale; name: string; sender: string; document: string; link: string; custom?: string | null; reminder?: boolean }): string {
  if (o.custom?.trim()) return `${o.custom.trim()}\n${o.link}`;
  if (o.reminder) return st(o.locale, 'msg.reminder', { document: o.document, link: o.link });
  return st(o.locale, o.name ? 'msg.invite' : 'msg.invite_noname', { name: o.name, sender: o.sender, document: o.document, link: o.link });
}

/** Ready-to-use sharing links. WhatsApp uses click-to-chat, which needs no API account. */
export function shareInfo(o: {
  baseUrl: string; slug: string; locale: Locale; name: string; phone: string | null; email: string | null;
  document: string; settings: Settings; custom?: string | null; reminder?: boolean;
}): ShareInfo {
  const link = signingLink(o.baseUrl, o.slug);
  const message = inviteMessage({ locale: o.locale, name: o.name, sender: o.settings.org_name, document: o.document, link, custom: o.custom, reminder: o.reminder });
  const phone = normalizePhone(o.phone, o.settings.country_code);
  const text = encodeURIComponent(message);
  return {
    link,
    message,
    whatsapp_url: phone ? `https://wa.me/${phone}?text=${text}` : `https://wa.me/?text=${text}`,
    sms_url: phone ? `sms:+${phone}?&body=${text}` : null,
    mailto_url: o.email
      ? `mailto:${encodeURIComponent(o.email)}?subject=${encodeURIComponent(st(o.locale, 'email.invite_subject', { sender: o.settings.org_name, document: o.document }))}&body=${text}`
      : null,
  };
}

export async function sendInviteEmail(o: { to: string; locale: Locale; name: string; document: string; link: string; custom?: string | null }): Promise<void> {
  const s = await getSettings();
  await sendMail({
    to: o.to,
    locale: o.locale,
    subject: st(o.locale, 'email.invite_subject', { sender: s.org_name, document: o.document }),
    greeting: o.name ? st(o.locale, 'email.greeting', { name: o.name }) : st(o.locale, 'email.greeting_noname'),
    body: o.custom?.trim() || st(o.locale, 'email.invite_body', { sender: s.org_name, document: o.document }),
    button: { label: st(o.locale, 'email.button'), url: o.link },
  }, s);
}

/** Webhook delivery: JSON body signed with HMAC-SHA256 in the X-Dahleh-Sign-Signature header. One retry. */
export async function fireWebhook(event: string, data: Record<string, unknown>): Promise<void> {
  const s = await getSettings();
  if (!s.webhook_url) return;
  const body = JSON.stringify({ event, created_at: new Date().toISOString(), data });
  const secret = await getOrCreateSecret('webhook');
  const attempt = () =>
    fetch(s.webhook_url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-dahleh-sign-event': event, 'x-dahleh-sign-signature': `sha256=${hmacHex(secret, body)}` },
      body,
      signal: AbortSignal.timeout(10000),
    }).then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); });
  attempt().catch(() => new Promise((r) => setTimeout(r, 5000)).then(attempt)).catch((e) => console.warn(`[webhook] ${event} failed: ${e.message}`));
}
