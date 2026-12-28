import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { CheckCircle2, FileSearch, FileSignature, FileX2, ShieldAlert, Upload } from 'lucide-react';
import { isValidEmail } from '../../shared/util';
import { ApiError, api, errorText } from '../api';
import { useI18n } from '../i18n';
import { Button, Field as FormField, PageLoader, cx } from '../components/ui';
import { Notice, PublicShell } from './Sign';

/** Landing page of a template's public link: the visitor identifies themselves and gets a personal copy to sign. */
export function ShareStart() {
  const { slug = '' } = useParams();
  const { t, locale, setLocale } = useI18n();
  const navigate = useNavigate();
  const [info, setInfo] = useState<{ name: string; org_name: string; default_locale: 'en' | 'he' | 'ar' } | null>(null);
  const [missing, setMissing] = useState(false);
  const [form, setForm] = useState({ name: '', phone: '', email: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    api.get(`/share/${slug}`).then((x) => { setInfo(x); setLocale(x.default_locale, false); document.title = x.name; }, () => setMissing(true));
  }, [slug, setLocale]);

  if (missing) return <PublicShell><Notice icon={<FileX2 className="size-7" />} title={t('sign.not_found_title')} text={t('sign.not_found_text')} /></PublicShell>;
  if (!info) return <PublicShell><PageLoader /></PublicShell>;

  const emailBad = !!form.email.trim() && !isValidEmail(form.email.trim());

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (emailBad) return;
    setBusy(true); setError('');
    try {
      const r = await api.post<{ slug: string }>(`/share/${slug}`, { name: form.name.trim(), phone: form.phone.trim(), email: form.email.trim(), locale });
      navigate(`/s/${r.slug}`, { replace: true });
    } catch (err) { setError(errorText(err, t)); setBusy(false); }
  }

  return (
    <PublicShell org={info.org_name}>
      <main className="mx-auto w-full max-w-md px-4 py-10">
        <div className="card px-6 py-8">
          <div className="mx-auto mb-4 grid size-14 place-items-center rounded-full bg-accent-soft text-accent"><FileSignature className="size-7" /></div>
          <h1 className="text-center text-xl font-semibold" dir="auto">{info.name}</h1>
          <p className="mt-2 text-center text-muted">{t('start.intro', { org: info.org_name })}</p>
          <form onSubmit={submit} className="mt-6 space-y-4">
            <FormField label={t('sign.full_name')}><input className="field-input h-12" dir="auto" required minLength={2} maxLength={120} autoComplete="name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} name="name" /></FormField>
            <FormField label={<>{t('send.phone')} <span className="font-normal text-muted">· {t('common.optional')}</span></>}><input className="field-input ltr h-12" type="tel" maxLength={30} autoComplete="tel" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} name="phone" /></FormField>
            <FormField label={<>{t('common.email')} <span className="font-normal text-muted">· {t('common.optional')}</span></>} hint={t('start.email_hint')} error={emailBad ? t('err.email') : undefined}>
              <input className="field-input ltr h-12" type="email" maxLength={200} autoComplete="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} name="email" />
            </FormField>
            {error && <p className="text-sm text-danger">{error}</p>}
            <Button type="submit" variant="primary" size="lg" className="w-full" loading={busy}>{t('start.continue')}</Button>
          </form>
        </div>
      </main>
    </PublicShell>
  );
}

interface VerifiedDoc { id: string; name: string; completed_at: string; signers: { name: string; completed_at: string }[] }

/** Checks a PDF against the registry. The file is hashed in the browser and never uploaded. */
export function Verify() {
  const { id } = useParams();
  const { t, formatDate } = useI18n();
  const [expected, setExpected] = useState<{ org_name: string; document: VerifiedDoc } | null>(null);
  const [unknownId, setUnknownId] = useState(false);
  const [result, setResult] = useState<{ match: boolean; document?: VerifiedDoc; file: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    document.title = t('verify.title');
    if (id) api.get(`/verify/${id}`).then(setExpected, (e) => { if (e instanceof ApiError && e.status === 404) setUnknownId(true); });
  }, [id, t]);

  async function check(file: File | undefined | null) {
    if (!file) return;
    setBusy(true); setError('');
    try {
      const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
      const sha256 = Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('');
      const r = await api.post<{ match: boolean; document?: VerifiedDoc }>('/verify', { sha256, ...(id ? { id } : {}) });
      setResult({ ...r, file: file.name });
    } catch (e) { setError(errorText(e, t)); } finally { setBusy(false); }
  }

  const doc = result?.document ?? expected?.document;

  return (
    <PublicShell org={expected?.org_name}>
      <main className="mx-auto w-full max-w-xl px-4 py-10">
        <h1 className="text-2xl font-semibold tracking-tight">{t('verify.title')}</h1>
        <p className="mt-1 text-muted">{t('verify.text')}</p>

        {unknownId && <p className="mt-5 rounded-lg bg-warn-soft px-4 py-3 text-sm text-warn">{t('verify.unknown_id')}</p>}
        {expected && !result && (
          <div className="card mt-5 p-5">
            <div className="text-[13px] text-muted">{t('verify.registered')}</div>
            <div className="mt-0.5 font-semibold" dir="auto">{expected.document.name}</div>
            <div className="mt-1 text-sm text-muted">{t('verify.completed_on', { date: formatDate(expected.document.completed_at) })}</div>
          </div>
        )}

        <label
          onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
          onDrop={(e) => { e.preventDefault(); setOver(false); void check(e.dataTransfer.files?.[0]); }}
          className={cx('mt-5 flex cursor-pointer flex-col items-center gap-2 rounded-xl border-2 border-dashed bg-surface px-6 py-10 text-center transition-colors', over ? 'border-accent bg-accent-soft' : 'border-line-strong hover:bg-canvas')}>
          {busy ? <PageLoader /> : <>
            <div className="grid size-12 place-items-center rounded-full bg-accent-soft text-accent">{result ? <FileSearch className="size-6" /> : <Upload className="size-6" />}</div>
            <span className="font-medium">{result ? t('verify.another') : t('verify.choose')}</span>
            <span className="hint max-w-xs">{t('verify.privacy')}</span>
          </>}
          <input type="file" accept="application/pdf" className="sr-only" data-testid="verify-input" onChange={(e) => { void check(e.target.files?.[0]); e.target.value = ''; }} />
        </label>
        {error && <p className="mt-3 text-sm text-danger">{error}</p>}

        {result && (result.match && doc ? (
          <div className="mt-5 rounded-xl border border-ok/30 bg-ok-soft p-5" data-testid="verify-ok">
            <div className="flex items-center gap-2.5 font-semibold text-ok"><CheckCircle2 className="size-6" aria-hidden />{t('verify.ok_title')}</div>
            <p className="mt-1 text-sm text-ink-2">{t('verify.ok_text')}</p>
            <dl className="mt-4 space-y-2.5 text-sm">
              <div><dt className="text-[13px] text-muted">{t('audit.doc_name')}</dt><dd className="font-medium" dir="auto">{doc.name}</dd></div>
              <div><dt className="text-[13px] text-muted">{t('audit.doc_id')}</dt><dd className="ltr mono">{doc.id}</dd></div>
              <div><dt className="text-[13px] text-muted">{t('audit.completed')}</dt><dd>{formatDate(doc.completed_at)}</dd></div>
              <div><dt className="text-[13px] text-muted">{t('audit.signers')}</dt>
                <dd><ul>{doc.signers.map((s, i) => <li key={i}><span dir="auto">{s.name}</span> <span className="text-muted">· {formatDate(s.completed_at)}</span></li>)}</ul></dd></div>
            </dl>
          </div>
        ) : (
          <div className="mt-5 rounded-xl border border-danger/30 bg-danger-soft p-5" data-testid="verify-fail">
            <div className="flex items-center gap-2.5 font-semibold text-danger"><ShieldAlert className="size-6" aria-hidden />{t('verify.fail_title')}</div>
            <p className="mt-1 text-sm text-ink-2">{t('verify.fail_text')}</p>
          </div>
        ))}
      </main>
    </PublicShell>
  );
}

/** Public privacy policy. Shows the organisation's own text when one is saved, otherwise the built-in policy. */
export function Privacy() {
  const { t, setLocale } = useI18n();
  const [site, setSite] = useState<{ org_name: string; default_locale: 'en' | 'he' | 'ar'; contact_email: string; privacy_text: string } | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    api.get('/site').then((x) => { setSite(x); if (!localStorage.getItem('dahleh-sign.locale')) setLocale(x.default_locale, false); }, () => setFailed(true));
  }, [setLocale]);
  useEffect(() => { if (site) document.title = `${t('privacy.title')} · ${site.org_name}`; }, [site, t]);

  if (failed) return <PublicShell><Notice icon={<ShieldAlert className="size-7" />} title={t('err.generic')} /></PublicShell>;
  if (!site) return <PublicShell><PageLoader /></PublicShell>;

  const org = site.org_name;
  const contact = site.contact_email
    ? <a className="ltr font-medium text-accent hover:underline" href={`mailto:${site.contact_email}`}>{site.contact_email}</a>
    : null;
  return (
    <PublicShell org={org} wide>
      <main className="mx-auto w-full max-w-3xl px-4 py-8" data-testid="privacy-page">
        <h1 className="text-2xl font-semibold tracking-tight">{t('privacy.title')}</h1>
        <p className="mt-1 text-muted" dir="auto">{org}</p>
        {site.privacy_text ? (
          <div className="card mt-6 whitespace-pre-wrap p-6 leading-relaxed" dir="auto">{site.privacy_text}</div>
        ) : (
          <div className="card mt-6 space-y-6 p-6 leading-relaxed">
            <p>{t('privacy.intro', { org })}</p>
            {[1, 2, 3, 4, 5, 6, 7, 8].map((n) => (
              <section key={n}>
                <h2 className="font-semibold">{t(`privacy.s${n}_title`)}</h2>
                <p className="mt-1.5 whitespace-pre-line text-ink-2">{t(`privacy.s${n}_text`, { org })}</p>
              </section>
            ))}
          </div>
        )}
        <div className="card mt-4 p-6">
          <h2 className="font-semibold">{t('privacy.contact_title')}</h2>
          <p className="mt-1.5 text-ink-2">{contact ? <>{t('privacy.contact_email', { org })} {contact}</> : t('privacy.contact_none', { org })}</p>
        </div>
      </main>
    </PublicShell>
  );
}
