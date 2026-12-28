import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useParams } from 'react-router-dom';
import {
  AlertTriangle, Ban, Check, CheckCircle2, ChevronDown, Clock, Download, FileX2, ImagePlus, KeyRound, Lock, Mail, MoreVertical, PenLine, ShieldCheck,
} from 'lucide-react';
import type { DeviceSignature, Field, FieldValue, PageInfo, Values } from '../../shared/types';
import { canonicalValues, formatDateValue, isEmptyValue, isValidIdNumber, validateFieldValue } from '../../shared/util';
import { ApiError, api, errorText } from '../api';
import { useI18n } from '../i18n';
import { PdfPage, usePdf } from '../components/PdfView';
import { SignatureModal } from '../components/SignatureModal';
import { Button, Field as FormField, LanguageSwitch, Logo, Modal, PageLoader, Spinner, cx, useToast } from '../components/ui';

interface SignView {
  state: 'ready' | 'locked' | 'waiting' | 'completed' | 'declined' | 'voided' | 'expired';
  org_name: string;
  locale: 'en' | 'he' | 'ar';
  auth_method: 'none' | 'access_code' | 'email_otp';
  locked_out: boolean;
  email_hint: string | null;
  document: { id?: string; name: string; sha256?: string; pages?: PageInfo[] };
  signer: { id: string; name: string; phone: string | null; email: string | null; role: string } | null;
  require_id: boolean;
  multi_party: boolean;
  fields: Field[];
  submission_completed: boolean;
  signers_done: number;
  signers_total: number;
  decline_reason: string | null;
}

export function PublicShell({ org, children, wide }: { org?: string; children: ReactNode; wide?: boolean }) {
  return (
    <div className="min-h-dvh flex flex-col">
      <header className="sticky top-0 z-30 border-b border-line bg-surface/95 backdrop-blur">
        <div className={cx('mx-auto flex h-14 items-center justify-between gap-3 px-4', wide ? 'max-w-4xl' : 'max-w-xl')}>
          <Logo name={org} />
          <LanguageSwitch persist={false} compact />
        </div>
      </header>
      {children}
      <PrivacyLink className="mt-auto pb-6 pt-8" />
    </div>
  );
}

export function PrivacyLink({ className }: { className?: string }) {
  const { t } = useI18n();
  return <p className={cx('text-center text-[13px]', className)}><a href="/privacy" className="text-muted underline-offset-2 hover:text-ink hover:underline">{t('privacy.link')}</a></p>;
}

export function Notice({ icon, tone = 'neutral', title, text, children }: { icon: ReactNode; tone?: 'neutral' | 'ok' | 'danger' | 'warn'; title: string; text?: string; children?: ReactNode }) {
  const tones = { neutral: 'bg-ink/5 text-ink-2', ok: 'bg-ok-soft text-ok', danger: 'bg-danger-soft text-danger', warn: 'bg-warn-soft text-warn' };
  return (
    <main className="mx-auto w-full max-w-xl px-4 py-10">
      <div className="card px-6 py-9 text-center">
        <div className={cx('mx-auto mb-4 grid size-14 place-items-center rounded-full', tones[tone])}>{icon}</div>
        <h1 className="text-xl font-semibold">{title}</h1>
        {text && <p className="mx-auto mt-2 max-w-sm text-muted">{text}</p>}
        {children && <div className="mt-6">{children}</div>}
      </div>
    </main>
  );
}

const todayIso = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const hex = (buf: ArrayBuffer) => Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');

/**
 * Signs the document hash and the entered values with a key pair created in this browser.
 * The private key is non-extractable and discarded afterwards, so only this device could have
 * produced the signature. Needs a secure context (HTTPS); returns null where unavailable.
 */
async function deviceSign(submitterId: string, documentSha: string, values: Values): Promise<DeviceSignature | null> {
  try {
    if (!window.crypto?.subtle) return null;
    const enc = new TextEncoder();
    const keys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']);
    const payload = JSON.stringify({
      v: 1, submitter_id: submitterId, document_sha256: documentSha,
      values_sha256: hex(await crypto.subtle.digest('SHA-256', enc.encode(canonicalValues(values)))),
      signed_at: new Date().toISOString(),
    });
    const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keys.privateKey, enc.encode(payload));
    let bin = '';
    for (const b of new Uint8Array(sig)) bin += String.fromCharCode(b);
    return { alg: 'ECDSA-P256-SHA256', public_key: await crypto.subtle.exportKey('jwk', keys.publicKey), signature: btoa(bin), payload };
  } catch {
    return null;
  }
}

async function photoToDataUrl(file: File): Promise<string> {
  const img = new Image();
  const url = URL.createObjectURL(file);
  try {
    await new Promise<void>((resolve, reject) => { img.onload = () => resolve(); img.onerror = () => reject(new Error('image')); img.src = url; });
  } finally { URL.revokeObjectURL(url); }
  const scale = Math.min(1, 1400 / Math.max(img.width, img.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(img.width * scale); canvas.height = Math.round(img.height * scale);
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', 0.85);
}

export default function SignPage() {
  const { slug = '' } = useParams();
  const { t, setLocale } = useI18n();
  const unlockKey = `dahleh-sign.unlock.${slug}`;
  const [unlock, setUnlock] = useState(() => localStorage.getItem(unlockKey) ?? '');
  const [view, setView] = useState<SignView | null>(null);
  const [failure, setFailure] = useState<'not_found' | 'generic' | null>(null);
  const localeSet = useRef(false);

  const headers = useMemo(() => (unlock ? { 'x-unlock': unlock } : undefined), [unlock]);

  const load = useCallback(async () => {
    try {
      const v = await api.get<SignView>(`/sign/${slug}`, headers);
      if (!localeSet.current) { setLocale(v.locale, false); localeSet.current = true; }
      setView(v);
      document.title = v.document.name;
    } catch (e) {
      setFailure(e instanceof ApiError && e.status === 404 ? 'not_found' : 'generic');
    }
  }, [slug, headers, setLocale]);

  useEffect(() => { void load(); }, [load]);

  if (failure === 'not_found') return <PublicShell><Notice icon={<FileX2 className="size-7" />} title={t('sign.not_found_title')} text={t('sign.not_found_text')} /></PublicShell>;
  if (failure) return <PublicShell><Notice icon={<AlertTriangle className="size-7" />} tone="danger" title={t('err.generic')}><Button onClick={() => { setFailure(null); void load(); }}>{t('common.retry')}</Button></Notice></PublicShell>;
  if (!view) return <PublicShell><PageLoader /></PublicShell>;

  const downloadUrl = `/api/sign/${slug}/download${unlock ? `?u=${unlock}` : ''}`;

  switch (view.state) {
    case 'locked':
      return <PublicShell org={view.org_name}><Locked slug={slug} view={view} onUnlocked={(token) => { localStorage.setItem(unlockKey, token); setUnlock(token); }} /></PublicShell>;
    case 'voided':
      return <PublicShell org={view.org_name}><Notice icon={<Ban className="size-7" />} title={t('sign.voided_title')} text={t('sign.voided_text', { org: view.org_name })} /></PublicShell>;
    case 'expired':
      return <PublicShell org={view.org_name}><Notice icon={<Clock className="size-7" />} tone="warn" title={t('sign.expired_title')} text={t('sign.expired_text', { org: view.org_name })} /></PublicShell>;
    case 'declined':
      return <PublicShell org={view.org_name}><Notice icon={<Ban className="size-7" />} title={t('sign.declined_title')} text={t('sign.declined_text')} /></PublicShell>;
    case 'waiting':
      return (
        <PublicShell org={view.org_name}>
          <Notice icon={<Clock className="size-7" />} tone="warn" title={t('sign.waiting_title')} text={t('sign.waiting_text', { done: view.signers_done, total: view.signers_total })}>
            <Button onClick={load}>{t('common.refresh')}</Button>
          </Notice>
        </PublicShell>
      );
    case 'completed':
      return (
        <PublicShell org={view.org_name}>
          <Notice icon={<CheckCircle2 className="size-8" />} tone="ok" title={t('sign.done_title')}
            text={view.submission_completed ? t('sign.done_text_all', { document: view.document.name }) : t('sign.done_text_waiting', { document: view.document.name })}>
            <a href={downloadUrl} data-testid="download-signed"
              className="inline-flex h-12 items-center justify-center gap-2 rounded-lg bg-accent px-5 font-medium text-white shadow-sm hover:bg-accent-strong">
              <Download className="size-5" aria-hidden />{view.submission_completed ? t('sign.download_final') : t('sign.download_copy')}
            </a>
            {view.submission_completed && <p className="hint mt-4 flex items-center justify-center gap-1.5"><ShieldCheck className="size-4" aria-hidden />{t('sign.sealed_note')}</p>}
          </Notice>
        </PublicShell>
      );
    default:
      return <Signing slug={slug} view={view} headers={headers} onDone={load} />;
  }
}

function Locked({ slug, view, onUnlocked }: { slug: string; view: SignView; onUnlocked: (token: string) => void }) {
  const { t, locale } = useI18n();
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState('');
  const [lockedOut, setLockedOut] = useState(view.locked_out);
  const otp = view.auth_method === 'email_otp';

  async function sendCode() {
    setSending(true); setError('');
    try { await api.post(`/sign/${slug}/otp`, { locale }); setSent(true); } catch (e) { setError(errorText(e, t)); } finally { setSending(false); }
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setError('');
    try {
      const r = await api.post<{ token: string }>(`/sign/${slug}/unlock`, { code: code.trim() });
      onUnlocked(r.token);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'locked_out') setLockedOut(true);
      else if (err instanceof ApiError && err.code === 'wrong_code') setError(t('sign.wrong_code', { n: err.data?.attempts_left ?? 0 }));
      else setError(errorText(err, t));
    } finally { setBusy(false); }
  }

  if (lockedOut) return <Notice icon={<Lock className="size-7" />} tone="danger" title={t('sign.locked_out_title')} text={t('sign.locked_out_text', { org: view.org_name })} />;

  return (
    <main className="mx-auto w-full max-w-md px-4 py-10">
      <div className="card px-6 py-8">
        <div className="mx-auto mb-4 grid size-14 place-items-center rounded-full bg-accent-soft text-accent">{otp ? <Mail className="size-7" /> : <KeyRound className="size-7" />}</div>
        <h1 className="text-center text-xl font-semibold">{view.document.name}</h1>
        <p className="mt-2 text-center text-muted">{otp ? t('sign.otp_intro', { email: view.email_hint ?? '' }) : t('sign.code_intro', { org: view.org_name })}</p>
        {otp && !sent ? (
          <Button variant="primary" size="lg" className="mt-6 w-full" loading={sending} onClick={sendCode}>{t('sign.otp_send')}</Button>
        ) : (
          <form onSubmit={submit} className="mt-6">
            <FormField label={otp ? t('sign.otp_label') : t('sign.code_label')} error={error}>
              <input className="field-input ltr h-12 text-center text-lg tracking-[0.3em]" autoFocus value={code} onChange={(e) => setCode(e.target.value)}
                inputMode={otp ? 'numeric' : 'text'} autoComplete="one-time-code" maxLength={40} data-testid="unlock-code" />
            </FormField>
            <Button type="submit" variant="primary" size="lg" className="mt-4 w-full" loading={busy} disabled={!code.trim()}>{t('sign.open_document')}</Button>
            {otp && <button type="button" className="mx-auto mt-4 block text-sm font-medium text-accent hover:underline disabled:text-muted" disabled={sending} onClick={sendCode}>{t('sign.otp_resend')}</button>}
          </form>
        )}
        {otp && !sent && error && <p className="mt-3 text-center text-sm text-danger">{error}</p>}
      </div>
    </main>
  );
}

function fieldTitle(f: Field, t: (k: string) => string): string {
  return f.label || t(`field.${f.type}`);
}

function Signing({ slug, view, headers, onDone }: { slug: string; view: SignView; headers?: Record<string, string>; onDone: () => void }) {
  const { t, dir } = useI18n();
  const toast = useToast();
  const signer = view.signer!;
  const pages = view.document.pages!;
  const draftKey = `dahleh-sign.draft.${slug}`;

  const fields = useMemo(() => [...view.fields].sort((a, b) => a.page - b.page || a.y - b.y || a.x - b.x), [view.fields]);
  const [values, setValues] = useState<Values>(() => {
    const initial: Values = {};
    for (const f of view.fields) {
      if (f.type === 'name' && signer.name) initial[f.id] = signer.name;
      else if (f.type === 'phone' && signer.phone) initial[f.id] = signer.phone;
      else if (f.type === 'date') initial[f.id] = todayIso();
    }
    try { Object.assign(initial, JSON.parse(sessionStorage.getItem(draftKey) ?? '{}')); } catch { /* ignore a corrupt draft */ }
    return initial;
  });
  const [data, setData] = useState<ArrayBuffer | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const { pdf, failed } = usePdf(data);
  const [active, setActive] = useState<Field | null>(null);
  const [pulse, setPulse] = useState<string | null>(null);
  const [finishing, setFinishing] = useState(false);
  const [declining, setDeclining] = useState(false);
  const [menu, setMenu] = useState(false);
  const fieldEls = useRef(new Map<string, HTMLElement>());
  const photoInput = useRef<HTMLInputElement>(null);
  const photoField = useRef<Field | null>(null);

  useEffect(() => {
    api.bytes(`/sign/${slug}/document`, headers).then(setData, () => setLoadFailed(true));
  }, [slug, headers]);

  useEffect(() => {
    try { sessionStorage.setItem(draftKey, JSON.stringify(values)); } catch { /* storage full: drafts are best-effort */ }
  }, [values, draftKey]);

  const required = fields.filter((f) => f.required);
  const missing = required.filter((f) => isEmptyValue(values[f.id]));
  const doneCount = required.length - missing.length;
  const lastSignature = useMemo(() => {
    const f = fields.find((x) => x.type === 'signature' && !isEmptyValue(values[x.id]));
    return f ? (values[f.id] as string) : null;
  }, [fields, values]);

  const setValue = (id: string, v: FieldValue | undefined) => setValues((prev) => {
    const next = { ...prev };
    if (v === undefined || v === '' || v === false) delete next[id]; else next[id] = v;
    return next;
  });

  function focusField(f: Field) {
    const el = fieldEls.current.get(f.id);
    el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    setPulse(f.id);
  }

  function open(f: Field) {
    setPulse(f.id);
    if (f.type === 'checkbox') { setValue(f.id, !values[f.id]); return; }
    if (f.type === 'image') { photoField.current = f; photoInput.current?.click(); return; }
    // A second signature field reuses the signature the person has just made.
    if (f.type === 'signature' && isEmptyValue(values[f.id]) && lastSignature) { setValue(f.id, lastSignature); return; }
    setActive(f);
  }

  function next() {
    const target = missing[0];
    if (!target) { setFinishing(true); return; }
    focusField(target);
    if (target.type !== 'checkbox' && target.type !== 'image') window.setTimeout(() => open(target), 350);
  }

  function saved(f: Field, v: FieldValue | undefined) {
    setValue(f.id, v);
    setActive(null);
    const after = fields.filter((x) => x.required && x.id !== f.id && isEmptyValue(values[x.id]));
    if (after[0]) window.setTimeout(() => focusField(after[0]), 200);
  }

  return (
    <div className="min-h-dvh bg-canvas pb-28">
      <header className="sticky top-0 z-30 border-b border-line bg-surface/95 backdrop-blur">
        <div className="mx-auto flex h-14 max-w-4xl items-center justify-between gap-2 px-3 sm:px-4">
          <div className="min-w-0">
            <div className="truncate text-[13px] text-muted">{view.org_name}</div>
            <h1 className="truncate text-[15px] font-semibold leading-tight">{view.document.name}</h1>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <LanguageSwitch persist={false} compact />
            <div className="relative">
              <button className="grid size-9 place-items-center rounded-lg text-muted hover:bg-ink/5" onClick={() => setMenu((m) => !m)} aria-label={t('sign.more')} aria-expanded={menu}>
                <MoreVertical className="size-5" />
              </button>
              {menu && (
                <>
                  <div className="fixed inset-0 z-10" onClick={() => setMenu(false)} />
                  <div className="absolute end-0 z-20 mt-1 w-56 rounded-xl border border-line bg-surface p-1 shadow-pop animate-pop">
                    <a href={`/api/sign/${slug}/document${headers ? `?u=${headers['x-unlock']}` : ''}`} target="_blank" rel="noreferrer" className="flex items-center gap-2 rounded-lg px-3 py-2 text-sm hover:bg-canvas" onClick={() => setMenu(false)}>
                      <Download className="size-4 text-muted" aria-hidden />{t('sign.open_pdf')}
                    </a>
                    <button className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-start text-sm text-danger hover:bg-danger-soft" onClick={() => { setMenu(false); setDeclining(true); }}>
                      <Ban className="size-4" aria-hidden />{t('sign.decline')}
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-4xl px-2 pt-3 sm:px-4 sm:pt-5">
        <div className="mb-3 rounded-xl border border-accent-line bg-accent-soft px-4 py-3 text-sm text-accent-strong">
          <strong className="font-semibold">{signer.name ? t('sign.hello', { name: signer.name }) : t('sign.hello_noname')}</strong>{' '}
          {fields.length ? t('sign.intro') : t('sign.intro_nofields')}
        </div>
        {(loadFailed || failed) && <div className="card px-5 py-8 text-center text-danger">{t('sign.pdf_failed')}</div>}
        {!data && !loadFailed && <div className="grid place-items-center py-16"><Spinner /></div>}
        <div className="space-y-3">
          {data && pages.map((info, i) => (
            <PdfPage key={i} pdf={pdf} index={i} info={info} className="rounded-sm">
              {fields.filter((f) => f.page === i).map((f) => (
                <FieldBox key={f.id} field={f} value={values[f.id]} pulse={pulse === f.id && isEmptyValue(values[f.id])}
                  elRef={(el) => { if (el) fieldEls.current.set(f.id, el); else fieldEls.current.delete(f.id); }}
                  onOpen={() => open(f)} />
              ))}
            </PdfPage>
          ))}
        </div>
        <p className="hint mx-auto mt-5 flex max-w-md items-start justify-center gap-1.5 text-center">
          <ShieldCheck className="mt-0.5 size-4 shrink-0" aria-hidden />{t('sign.secure_note')}
        </p>
        <PrivacyLink className="mt-3" />
      </main>

      <input ref={photoInput} type="file" accept="image/*" className="sr-only" onChange={async (e) => {
        const file = e.target.files?.[0];
        const f = photoField.current;
        e.target.value = '';
        if (!file || !f) return;
        try { setValue(f.id, await photoToDataUrl(file)); } catch { toast(t('sig.upload_error'), 'danger'); }
      }} />

      <div className="fixed inset-x-0 bottom-0 z-30 border-t border-line bg-surface/95 backdrop-blur pb-[env(safe-area-inset-bottom)]">
        <div className="mx-auto flex max-w-4xl items-center gap-3 px-3 py-3 sm:px-4">
          <div className="min-w-0 flex-1">
            <div className="flex items-center justify-between text-[13px] text-muted">
              <span>{required.length ? t('sign.progress', { done: doneCount, total: required.length }) : t('sign.no_required')}</span>
            </div>
            <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-line" dir={dir}>
              <div className="h-full rounded-full bg-accent transition-all duration-300" style={{ width: `${required.length ? (doneCount / required.length) * 100 : 100}%` }} />
            </div>
          </div>
          <Button variant="primary" size="lg" className="min-w-32" onClick={next} data-testid="sign-next"
            icon={missing.length ? <ChevronDown className="size-5" /> : <Check className="size-5" />}>
            {missing.length ? (doneCount === 0 ? t('sign.start') : t('sign.next')) : t('sign.finish')}
          </Button>
        </div>
      </div>

      {active && (active.type === 'signature' || active.type === 'initials') && (
        <SignatureModal kind={active.type} name={signer.name || String(values[fields.find((f) => f.type === 'name')?.id ?? ''] ?? '')} onClose={() => setActive(null)}
          onDone={(url) => {
            // Fill every empty field of the same kind at once; people expect to sign only once.
            const same = fields.filter((f) => f.type === active.type && (f.id === active.id || isEmptyValue(values[f.id])));
            setValues((prev) => ({ ...prev, ...Object.fromEntries(same.map((f) => [f.id, url])) }));
            setActive(null);
            const after = fields.filter((x) => x.required && !same.includes(x) && isEmptyValue(values[x.id]));
            if (after[0]) window.setTimeout(() => focusField(after[0]), 200);
          }} />
      )}
      {active && active.type !== 'signature' && active.type !== 'initials' && (
        <ValueEditor field={active} value={values[active.id]} onClose={() => setActive(null)} onSave={(v) => saved(active, v)} />
      )}
      {finishing && <Finish slug={slug} view={view} headers={headers} values={values} onClose={() => setFinishing(false)}
        onDone={() => { sessionStorage.removeItem(draftKey); onDone(); }}
        onFieldErrors={(ids) => { setFinishing(false); const f = fields.find((x) => ids.includes(x.id)); if (f) { focusField(f); setActive(f.type === 'checkbox' || f.type === 'image' ? null : f); } }} />}
      {declining && <Decline slug={slug} headers={headers} onClose={() => setDeclining(false)} onDone={onDone} />}
    </div>
  );
}

function FieldBox({ field: f, value, pulse, onOpen, elRef }: { field: Field; value: FieldValue | undefined; pulse: boolean; onOpen: () => void; elRef: (el: HTMLElement | null) => void }) {
  const { t } = useI18n();
  const empty = isEmptyValue(value);
  const isImage = f.type === 'signature' || f.type === 'initials' || f.type === 'image';
  const Icon = f.type === 'signature' || f.type === 'initials' ? PenLine : f.type === 'image' ? ImagePlus : null;
  return (
    <button
      ref={elRef}
      type="button"
      onClick={onOpen}
      data-testid={`field-${f.type}`}
      data-field={f.id}
      aria-label={fieldTitle(f, t) + (f.required ? ` (${t('sign.required')})` : '')}
      style={{ left: `${f.x * 100}%`, top: `${f.y * 100}%`, width: `${f.w * 100}%`, height: `${f.h * 100}%`, containerType: 'size' }}
      className={cx(
        'absolute flex items-center justify-center overflow-hidden rounded-[3px] border transition-colors',
        empty
          ? f.required ? 'border-accent bg-accent-soft/85 text-accent-strong hover:bg-accent-soft' : 'border-dashed border-line-strong bg-white/70 text-muted hover:bg-white'
          : 'border-transparent hover:border-accent/50 hover:bg-accent-soft/30',
        pulse && 'pulse-ring z-10',
      )}
    >
      {empty ? (
        f.type === 'checkbox' ? null : (
          <span className="flex items-center gap-[0.3em] px-1 font-medium leading-none" style={{ fontSize: 'clamp(7px, 46cqh, 13px)' }}>
            {Icon && <Icon style={{ width: '1.1em', height: '1.1em' }} aria-hidden />}
            <span className="truncate">{fieldTitle(f, t)}{f.required ? ' *' : ''}</span>
          </span>
        )
      ) : isImage ? (
        <img src={String(value)} alt="" className="size-full object-contain" />
      ) : f.type === 'checkbox' ? (
        <Check className="size-full text-ink" strokeWidth={3} aria-hidden />
      ) : (
        <span dir="auto" className="w-full truncate px-[2px] text-start leading-none text-ink" style={{ fontSize: 'clamp(6px, 58cqh, 15px)' }}>
          {f.type === 'date' ? formatDateValue(String(value)) : String(value)}
        </span>
      )}
    </button>
  );
}

function ValueEditor({ field: f, value, onSave, onClose }: { field: Field; value: FieldValue | undefined; onSave: (v: FieldValue | undefined) => void; onClose: () => void }) {
  const { t } = useI18n();
  const [draft, setDraft] = useState(typeof value === 'string' ? value : '');
  const [error, setError] = useState('');
  const multiline = f.type === 'text' && f.h / f.w > 0.22;

  function save(e?: React.FormEvent) {
    e?.preventDefault();
    const v = draft.trim();
    const err = validateFieldValue(f, v);
    if (err) { setError(t(err)); return; }
    onSave(v || undefined);
  }

  return (
    <Modal title={fieldTitle(f, t)} onClose={onClose} footer={<>
      {!f.required && !isEmptyValue(value) && <Button variant="ghost" onClick={() => onSave(undefined)}>{t('common.clear')}</Button>}
      <Button variant="primary" onClick={() => save()} data-testid="value-save">{t('common.done')}</Button>
    </>}>
      <form onSubmit={save}>
        {f.type === 'select' ? (
          <div className="space-y-1.5" role="radiogroup">
            {(f.options ?? []).map((opt) => (
              <label key={opt} className={cx('flex items-center gap-3 rounded-lg border px-3 py-2.5', draft === opt ? 'border-accent bg-accent-soft' : 'border-line hover:bg-canvas')}>
                <input type="radio" name="opt" className="size-4 accent-accent" checked={draft === opt} onChange={() => { setDraft(opt); setError(''); }} />
                <span dir="auto">{opt}</span>
              </label>
            ))}
          </div>
        ) : multiline ? (
          <textarea autoFocus rows={4} dir="auto" className="field-input" value={draft} maxLength={2000} onChange={(e) => { setDraft(e.target.value); setError(''); }} data-testid="value-input" />
        ) : (
          <input autoFocus dir={f.type === 'text' || f.type === 'name' ? 'auto' : 'ltr'} className="field-input h-12 text-base" value={draft} maxLength={f.type === 'id_number' ? 9 : 300}
            type={f.type === 'date' ? 'date' : f.type === 'phone' ? 'tel' : 'text'} inputMode={f.type === 'id_number' ? 'numeric' : undefined}
            autoComplete={f.type === 'name' ? 'name' : f.type === 'phone' ? 'tel' : 'off'}
            onChange={(e) => { setDraft(e.target.value); setError(''); }} data-testid="value-input" />
        )}
        {f.type === 'id_number' && !error && <p className="hint mt-2">{t('sign.id_hint')}</p>}
        {error && <p className="mt-2 text-sm text-danger">{error}</p>}
      </form>
    </Modal>
  );
}

function Finish({ slug, view, headers, values, onClose, onDone, onFieldErrors }: {
  slug: string; view: SignView; headers?: Record<string, string>; values: Values; onClose: () => void; onDone: () => void; onFieldErrors: (ids: string[]) => void;
}) {
  const { t, locale } = useI18n();
  const toast = useToast();
  const signer = view.signer!;
  const nameFromField = view.fields.find((f) => f.type === 'name' && typeof values[f.id] === 'string');
  const idFromField = view.fields.find((f) => f.type === 'id_number' && typeof values[f.id] === 'string');
  const [name, setName] = useState(signer.name || (nameFromField ? String(values[nameFromField.id]) : ''));
  const [idNumber, setIdNumber] = useState(idFromField ? String(values[idFromField.id]) : '');
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const idOk = !view.require_id || isValidIdNumber(idNumber);
  const canSubmit = consent && name.trim().length > 1 && idOk;

  async function submit() {
    setBusy(true); setError('');
    try {
      const device = await deviceSign(signer.id, view.document.sha256!, values);
      await api.post(`/sign/${slug}/complete`, {
        values, consent: true, name: name.trim(), locale,
        ...(view.require_id ? { id_number: idNumber.trim() } : {}),
        device_signature: device,
      }, headers);
      onDone();
    } catch (e) {
      if (e instanceof ApiError && e.code === 'invalid_fields') { toast(t('sign.fix_fields'), 'danger'); onFieldErrors(Object.keys(e.data?.fields ?? {})); return; }
      setError(e instanceof ApiError && e.code === 'not_ready' ? t('sign.no_longer_available') : errorText(e, t));
    } finally { setBusy(false); }
  }

  return (
    <Modal title={t('sign.finish_title')} onClose={onClose} footer={
      <Button variant="primary" size="lg" className="w-full" disabled={!canSubmit} loading={busy} onClick={submit} data-testid="sign-submit">{t('sign.sign_and_finish')}</Button>
    }>
      <div className="space-y-4">
        {!signer.name && (
          <FormField label={t('sign.full_name')}>
            <input className="field-input h-12" dir="auto" value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" maxLength={120} />
          </FormField>
        )}
        {view.require_id && (
          <FormField label={t('field.id_number')} hint={t('sign.id_hint')} error={idNumber.length >= 5 && !idOk ? t('err.id_number') : undefined}>
            <input className="field-input ltr h-12" inputMode="numeric" maxLength={9} value={idNumber} onChange={(e) => setIdNumber(e.target.value.replace(/\D/g, ''))} data-testid="finish-id" />
          </FormField>
        )}
        <label className={cx('flex items-start gap-3 rounded-xl border p-3.5', consent ? 'border-accent bg-accent-soft' : 'border-line-strong')}>
          <input type="checkbox" className="mt-0.5 size-5 shrink-0 accent-accent" checked={consent} onChange={(e) => setConsent(e.target.checked)} data-testid="consent" />
          <span className="text-sm leading-relaxed">{t('sign.consent', { name: name.trim() || '…', document: view.document.name })}</span>
        </label>
        {error && <p className="text-sm text-danger">{error}</p>}
      </div>
    </Modal>
  );
}

function Decline({ slug, headers, onClose, onDone }: { slug: string; headers?: Record<string, string>; onClose: () => void; onDone: () => void }) {
  const { t } = useI18n();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit() {
    setBusy(true);
    try { await api.post(`/sign/${slug}/decline`, { reason }, headers); onDone(); } catch (e) { setError(errorText(e, t)); setBusy(false); }
  }
  return (
    <Modal title={t('sign.decline_title')} onClose={onClose} footer={<>
      <Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button>
      <Button variant="danger" loading={busy} onClick={submit}>{t('sign.decline')}</Button>
    </>}>
      <p className="mb-3 text-sm text-muted">{t('sign.decline_text')}</p>
      <FormField label={t('sign.decline_reason')} error={error}>
        <textarea className="field-input" rows={3} dir="auto" maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
      </FormField>
    </Modal>
  );
}
