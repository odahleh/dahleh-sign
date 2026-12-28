import { useCallback, useEffect, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, Ban, Check, Copy, Download, Eye, KeyRound, Link2, Mail, MessageSquareText, Pencil, ShieldCheck, Trash2, Unlock } from 'lucide-react';
import { LOCALES, LOCALE_NAMES, type Locale, type Role } from '../../shared/types';
import { st, type ServerKey } from '../../shared/i18n';
import { normalizePhone } from '../../shared/util';
import { api, errorText } from '../api';
import { useI18n } from '../i18n';
import { useSession } from '../session';
import { Badge, Button, Field as FormField, Modal, PageLoader, StatusBadge, cx, useCopy, useToast } from '../components/ui';
import { Page } from './Admin';

interface Share { link: string; message: string; whatsapp_url: string; sms_url: string | null; mailto_url: string | null }
interface Submitter {
  id: string; role_id: string; name: string; email: string | null; phone: string | null; locale: Locale; status: string; auth_method: string;
  access_code: string | null; require_id: boolean; id_number: string | null; sent_at: string | null; sent_via: string | null; opened_at: string | null;
  completed_at: string | null; declined_at: string | null; decline_reason: string | null; locked_out: boolean; share: Share | null;
}
interface Event { id: string; type: string; submitter_id: string | null; data: any; ip: string | null; created_at: string }
interface Submission {
  id: string; name: string; status: string; template_id: string | null; signing_order: string; message: string | null; roles: Role[];
  original_sha256: string; final_sha256: string | null; expires_at: string | null; completed_at: string | null; created_at: string;
  submitters: Submitter[]; events: Event[];
}

export function WhatsAppIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="currentColor" aria-hidden>
      <path d="M12.04 2a9.9 9.9 0 0 0-8.5 15L2 22l5.150-1.350A9.900 9.900 0 1 0 12.040 2Zm0 1.800a8.100 8.100 0 1 1-4.130 15.080l-.300-.180-3.050.800.820-2.980-.200-.300A8.100 8.100 0 0 1 12.040 3.800Zm-3.300 4.300c-.170 0-.450.060-.690.320-.240.260-.900.880-.900 2.150s.920 2.490 1.050 2.660c.130.170 1.780 2.850 4.400 3.880 2.180.860 2.620.690 3.090.640.470-.040 1.530-.620 1.740-1.230.220-.600.220-1.120.150-1.230-.060-.100-.240-.170-.500-.300-.260-.130-1.530-.750-1.760-.840-.240-.090-.410-.130-.580.130-.170.260-.670.840-.820 1.010-.150.170-.300.190-.560.060-.260-.130-1.090-.400-2.080-1.280-.770-.690-1.290-1.530-1.440-1.790-.150-.260-.020-.400.110-.530.120-.120.260-.300.390-.450.130-.150.170-.260.260-.430.090-.170.040-.320-.020-.450-.060-.130-.570-1.400-.800-1.920-.200-.480-.410-.420-.570-.430l-.470-.010Z" />
    </svg>
  );
}

export default function SubmissionPage() {
  const { id = '' } = useParams();
  const { t, formatDate, locale } = useI18n();
  const toast = useToast();
  const copy = useCopy();
  const navigate = useNavigate();
  const fresh = !!(useLocation().state as any)?.fresh;
  const [sub, setSub] = useState<Submission | null>(null);
  const [confirm, setConfirm] = useState<'void' | 'delete' | null>(null);
  const [editing, setEditing] = useState<Submitter | null>(null);

  const load = useCallback(() => api.get<Submission>(`/submissions/${id}`).then(setSub, () => navigate('/', { replace: true })), [id, navigate]);
  useEffect(() => { void load(); }, [load]);
  // Follow progress live while signatures are outstanding.
  useEffect(() => {
    if (sub?.status !== 'pending') return;
    const timer = window.setInterval(() => { if (document.visibilityState === 'visible') void load(); }, 8000);
    return () => window.clearInterval(timer);
  }, [sub?.status, load]);

  if (!sub) return <PageLoader />;

  const nameOf = (sid: string | null) => sub.submitters.find((s) => s.id === sid)?.name || t('docs.unnamed');
  const describe = (e: Event) => st(locale, `event.${e.type}` as ServerKey, {
    name: e.data?.actor ?? nameOf(e.submitter_id),
    channel: e.data?.channel ? st(locale, `channel.${e.data.channel}` as ServerKey) : '',
    reason: e.data?.reason || '—',
  });
  const done = sub.submitters.filter((s) => s.status === 'completed').length;

  return (
    <Page>
      <Link to="/" className="mb-3 inline-flex items-center gap-1.5 text-sm font-medium text-muted hover:text-ink"><ArrowLeft className="size-4 rtl:-scale-x-100" />{t('nav.documents')}</Link>
      <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-2xl font-semibold tracking-tight" dir="auto">{sub.name}</h1>
            <StatusBadge status={sub.status} kind="doc" />
          </div>
          <p className="mt-1 text-muted">
            {t('sub.created_on', { date: formatDate(sub.created_at) })}
            {sub.status === 'pending' && <> · {t('sub.progress', { done, total: sub.submitters.length })}</>}
            {sub.status === 'pending' && sub.expires_at && <> · {t('sub.expires_on', { date: formatDate(sub.expires_at, false) })}</>}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <a href={`/api/submissions/${sub.id}/download`} className="inline-flex h-10 items-center gap-2 rounded-lg border border-line-strong bg-white px-3.5 text-sm font-medium hover:bg-canvas" data-testid="download">
            <Download className="size-4" aria-hidden />{sub.status === 'completed' ? t('sub.download_signed') : t('sub.download_current')}
          </a>
          {(sub.status === 'pending' || sub.status === 'expired') && <Button icon={<Ban className="size-4" />} onClick={() => setConfirm('void')}>{t('sub.void')}</Button>}
          <Button variant="ghost" icon={<Trash2 className="size-4" />} onClick={() => setConfirm('delete')} aria-label={t('common.delete')} />
        </div>
      </div>

      {fresh && sub.status === 'pending' && (
        <div className="mb-4 flex items-start gap-3 rounded-xl border border-accent-line bg-accent-soft px-4 py-3 text-sm text-accent-strong">
          <Check className="mt-0.5 size-5 shrink-0" aria-hidden />
          <div><strong className="font-semibold">{t('sub.ready_title')}</strong> {t('sub.ready_text')}</div>
        </div>
      )}

      <div className="grid gap-4 lg:grid-cols-[1fr_22rem]">
        <div className="space-y-4">
          {sub.submitters.map((m, i) => (
            <SignerCard key={m.id} m={m} sub={sub} index={i} onChanged={setSub} onEdit={() => setEditing(m)} />
          ))}
        </div>

        <div className="space-y-4">
          <div className="card p-5">
            <h2 className="mb-3 font-semibold">{t('sub.activity')}</h2>
            <ol className="relative space-y-3.5 border-s border-line ps-4">
              {[...sub.events].reverse().map((e) => (
                <li key={e.id} className="relative text-sm">
                  <span className={cx('absolute -start-[21px] top-1.5 size-2.5 rounded-full ring-4 ring-surface', e.type === 'completed' || e.type === 'sealed' ? 'bg-ok' : e.type === 'declined' || e.type === 'failed_code' || e.type === 'voided' ? 'bg-danger' : 'bg-line-strong')} aria-hidden />
                  <div dir="auto">{describe(e)}</div>
                  <div className="text-[13px] text-muted">{formatDate(e.created_at)}{e.ip ? <> · <span className="ltr mono">{e.ip}</span></> : null}</div>
                </li>
              ))}
            </ol>
          </div>
          <div className="card p-5">
            <h2 className="mb-3 flex items-center gap-2 font-semibold"><ShieldCheck className="size-[18px] text-accent" aria-hidden />{t('sub.integrity')}</h2>
            <dl className="space-y-3 text-sm">
              <div><dt className="text-[13px] text-muted">{t('audit.doc_id')}</dt><dd className="ltr mono break-all">{sub.id}</dd></div>
              <div><dt className="text-[13px] text-muted">{t('audit.doc_hash')}</dt><dd className="ltr mono break-all">{sub.original_sha256}</dd></div>
              {sub.final_sha256 && <div><dt className="text-[13px] text-muted">{t('sub.final_hash')}</dt><dd className="ltr mono break-all">{sub.final_sha256}</dd></div>}
            </dl>
            {sub.status === 'completed' && (
              <button className="mt-3 inline-flex items-center gap-1.5 text-sm font-medium text-accent hover:underline" onClick={() => copy(`${location.origin}/verify/${sub.id}`, t('share.link_copied'))}>
                <Link2 className="size-4" />{t('sub.copy_verify_link')}
              </button>
            )}
          </div>
        </div>
      </div>

      {confirm && (
        <Modal title={confirm === 'void' ? t('sub.void_title') : t('sub.delete_title')} onClose={() => setConfirm(null)} footer={<>
          <Button variant="ghost" onClick={() => setConfirm(null)}>{t('common.cancel')}</Button>
          <Button variant="danger" data-testid="confirm-action" onClick={async () => {
            try {
              if (confirm === 'void') { setSub(await api.post(`/submissions/${sub.id}/void`)); setConfirm(null); }
              else { await api.del(`/submissions/${sub.id}`); navigate('/'); }
            } catch (e) { toast(errorText(e, t), 'danger'); }
          }}>{confirm === 'void' ? t('sub.void') : t('common.delete')}</Button>
        </>}>
          <p className="text-sm text-muted">{confirm === 'void' ? t('sub.void_text') : t('sub.delete_text')}</p>
        </Modal>
      )}
      {editing && <EditSigner m={editing} onClose={() => setEditing(null)} onSaved={(s) => { setSub(s); setEditing(null); }} />}
    </Page>
  );
}

function SignerCard({ m, sub, index, onChanged, onEdit }: { m: Submitter; sub: Submission; index: number; onChanged: (s: Submission) => void; onEdit: () => void }) {
  const { t, formatDate } = useI18n();
  const { session } = useSession();
  const toast = useToast();
  const copy = useCopy();
  const [message, setMessage] = useState(m.share?.message ?? '');
  const [editMessage, setEditMessage] = useState(false);
  const [emailing, setEmailing] = useState(false);
  useEffect(() => { if (!editMessage) setMessage(m.share?.message ?? ''); }, [m.share?.message, editMessage]);

  const role = sub.roles.find((r) => r.id === m.role_id);
  const blocked = sub.signing_order === 'sequential' && sub.submitters.slice(0, index).some((o) => o.status !== 'completed');
  const phone = normalizePhone(m.phone, session.country_code);
  const text = encodeURIComponent(message);
  const whatsapp = phone ? `https://wa.me/${phone}?text=${text}` : `https://wa.me/?text=${text}`;

  const mark = (channel: string) => api.post<Submission>(`/submitters/${m.id}/sent`, { channel }).then(onChanged, () => {});

  async function sendEmail() {
    setEmailing(true);
    try { onChanged(await api.post<Submission>(`/submitters/${m.id}/email`)); toast(t('share.email_sent')); } catch (e) { toast(errorText(e, t), 'danger'); } finally { setEmailing(false); }
  }

  return (
    <div className="card p-5" data-testid="signer">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-[17px] font-semibold" dir="auto">{m.name || t('docs.unnamed')}</h2>
            <StatusBadge status={m.status} kind="signer" />
            {m.locked_out && <Badge tone="danger">{t('sub.locked_out')}</Badge>}
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[13px] text-muted">
            {sub.roles.length > 1 && role && <span dir="auto">{role.name}</span>}
            {m.phone && <span className="ltr">{m.phone}</span>}
            {m.email && <span className="ltr">{m.email}</span>}
            <span>{LOCALE_NAMES[m.locale]}</span>
          </div>
        </div>
        {m.share && <Button size="sm" variant="ghost" icon={<Pencil className="size-4" />} onClick={onEdit}>{t('common.edit')}</Button>}
      </div>

      {m.status === 'completed' && (
        <p className="mt-3 flex items-center gap-2 text-sm text-ok"><Check className="size-4" aria-hidden />{t('sub.signed_on', { date: formatDate(m.completed_at) })}{m.id_number ? <span className="text-muted">· {t('audit.id_number')} <span className="ltr mono">{m.id_number}</span></span> : null}</p>
      )}
      {m.status === 'declined' && <p className="mt-3 text-sm text-danger" dir="auto">{t('sub.declined_reason', { reason: m.decline_reason || '—' })}</p>}

      {m.share && (
        <div className="mt-4">
          {blocked && <p className="mb-3 rounded-lg bg-warn-soft px-3 py-2 text-sm text-warn">{t('sub.waiting_previous')}</p>}
          <div className="flex flex-wrap gap-2">
            <a href={whatsapp} target="_blank" rel="noreferrer" onClick={() => mark('whatsapp')} data-testid="share-whatsapp"
              className="inline-flex h-10 items-center gap-2 rounded-lg bg-[#128c4b] px-4 text-sm font-medium text-white shadow-sm hover:bg-[#0e7540]">
              <WhatsAppIcon className="size-[18px]" />{m.sent_at ? t('share.whatsapp_again') : t('share.whatsapp')}
            </a>
            <Button icon={<Copy className="size-4" />} data-testid="share-copy" onClick={async () => { await copy(m.share!.link, t('share.link_copied')); void mark('link'); }}>{t('share.copy_link')}</Button>
            {phone && <a href={`sms:+${phone}?&body=${text}`} onClick={() => mark('sms')} className="inline-flex h-10 items-center gap-2 rounded-lg border border-line-strong bg-white px-3.5 text-sm font-medium hover:bg-canvas"><MessageSquareText className="size-4" aria-hidden />SMS</a>}
            {m.email && (session.email_enabled
              ? <Button icon={<Mail className="size-4" />} loading={emailing} onClick={sendEmail}>{t('share.email')}</Button>
              : <a href={m.share.mailto_url ?? '#'} onClick={() => mark('email')} className="inline-flex h-10 items-center gap-2 rounded-lg border border-line-strong bg-white px-3.5 text-sm font-medium hover:bg-canvas"><Mail className="size-4" aria-hidden />{t('share.email')}</a>)}
            <a href={m.share.link} target="_blank" rel="noreferrer" className="inline-flex h-10 items-center gap-2 rounded-lg px-3 text-sm font-medium text-ink-2 hover:bg-ink/5" title={t('share.open_hint')}><Eye className="size-4" aria-hidden />{t('share.open')}</a>
          </div>

          <div className="mt-3 rounded-lg border border-line bg-canvas/60 p-3">
            <div className="mb-1 flex items-center justify-between gap-2">
              <span className="text-[13px] font-medium text-ink-2">{t('share.message_label', { language: LOCALE_NAMES[m.locale] })}</span>
              <span className="flex gap-1">
                <button className="rounded-md px-2 py-1 text-[13px] font-medium text-accent hover:bg-accent-soft" onClick={() => setEditMessage((v) => !v)}>{editMessage ? t('common.done') : t('common.edit')}</button>
                <button className="rounded-md px-2 py-1 text-[13px] font-medium text-accent hover:bg-accent-soft" onClick={() => copy(message, t('share.message_copied'))}>{t('share.copy_message')}</button>
              </span>
            </div>
            {editMessage
              ? <textarea className="field-input text-sm" rows={4} dir="auto" value={message} onChange={(e) => setMessage(e.target.value)} />
              : <p className="whitespace-pre-wrap break-words text-sm text-ink-2" dir="auto" data-testid="share-message">{message}</p>}
          </div>

          {m.auth_method === 'access_code' && m.access_code && (
            <p className="mt-3 flex flex-wrap items-center gap-2 text-sm"><KeyRound className="size-4 text-muted" aria-hidden />{t('share.access_code')} <span className="ltr mono rounded bg-ink/5 px-2 py-0.5 font-medium">{m.access_code}</span><span className="hint">{t('share.access_code_hint')}</span></p>
          )}
          {m.locked_out && (
            <Button size="sm" className="mt-3" icon={<Unlock className="size-4" />} onClick={async () => onChanged(await api.put<Submission>(`/submitters/${m.id}`, { reset_attempts: true }))}>{t('sub.unlock')}</Button>
          )}
        </div>
      )}
    </div>
  );
}

function EditSigner({ m, onClose, onSaved }: { m: Submitter; onClose: () => void; onSaved: (s: Submission) => void }) {
  const { t } = useI18n();
  const [form, setForm] = useState({ name: m.name, phone: m.phone ?? '', email: m.email ?? '', locale: m.locale });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setError('');
    try { onSaved(await api.put<Submission>(`/submitters/${m.id}`, { name: form.name.trim(), phone: form.phone.trim() || null, email: form.email.trim() || null, locale: form.locale })); }
    catch (err) { setError(errorText(err, t)); setBusy(false); }
  }
  return (
    <Modal title={t('sub.edit_signer')} onClose={onClose} footer={<>
      <Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button>
      <Button variant="primary" loading={busy} onClick={save}>{t('common.save')}</Button>
    </>}>
      <form onSubmit={save} className="space-y-4">
        <FormField label={t('send.full_name')}><input className="field-input" dir="auto" value={form.name} maxLength={120} onChange={(e) => setForm({ ...form, name: e.target.value })} /></FormField>
        <FormField label={t('send.phone')}><input className="field-input ltr" type="tel" value={form.phone} maxLength={30} onChange={(e) => setForm({ ...form, phone: e.target.value })} /></FormField>
        <FormField label={t('common.email')}><input className="field-input ltr" type="email" value={form.email} maxLength={200} onChange={(e) => setForm({ ...form, email: e.target.value })} /></FormField>
        <FormField label={t('send.language')}>
          <select className="field-input" value={form.locale} onChange={(e) => setForm({ ...form, locale: e.target.value as Locale })}>
            {LOCALES.map((l) => <option key={l} value={l}>{LOCALE_NAMES[l]}</option>)}
          </select>
        </FormField>
        {error && <p className="text-sm text-danger">{error}</p>}
      </form>
    </Modal>
  );
}
