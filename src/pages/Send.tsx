import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, ChevronDown, Send } from 'lucide-react';
import { LOCALES, LOCALE_NAMES, type AuthMethod, type Field, type Locale, type Role } from '../../shared/types';
import { isValidEmail, normalizePhone } from '../../shared/util';
import { api, errorText } from '../api';
import { useI18n } from '../i18n';
import { useSession } from '../session';
import { roleColor } from '../components/fieldMeta';
import { Button, Field as FormField, PageLoader, cx } from '../components/ui';
import { Page, PageHeader } from './Admin';

interface SignerForm { role_id: string; name: string; phone: string; email: string; locale: Locale; auth_method: AuthMethod; access_code: string; require_id: boolean; open: boolean }

export default function SendPage() {
  const { id = '' } = useParams();
  const { t, locale } = useI18n();
  const { session } = useSession();
  const navigate = useNavigate();
  const [tpl, setTpl] = useState<{ id: string; name: string; roles: Role[]; fields: Field[] } | null>(null);
  const [name, setName] = useState('');
  const [signers, setSigners] = useState<SignerForm[]>([]);
  const [order, setOrder] = useState<'parallel' | 'sequential'>('parallel');
  const [message, setMessage] = useState('');
  const [expires, setExpires] = useState('');
  const [sendEmail, setSendEmail] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [showErrors, setShowErrors] = useState(false);

  useEffect(() => {
    api.get(`/templates/${id}`).then((x) => {
      setTpl(x);
      setName(x.name);
      setSigners(x.roles.filter((r: Role) => x.fields.some((f: Field) => f.role === r.id)).map((r: Role) => ({
        role_id: r.id, name: '', phone: '', email: '', locale, auth_method: 'none', access_code: '', require_id: false, open: false,
      })));
    }, () => navigate('/templates', { replace: true }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  if (!tpl) return <PageLoader />;

  const set = (i: number, patch: Partial<SignerForm>) => setSigners((list) => list.map((s, k) => (k === i ? { ...s, ...patch } : s)));
  const problems = signers.map((s) => ({
    name: !s.name.trim(),
    phone: !!s.phone.trim() && normalizePhone(s.phone, session.country_code).length < 9,
    email: (!!s.email.trim() && !isValidEmail(s.email.trim())) || (s.auth_method === 'email_otp' && !s.email.trim()),
    access_code: s.auth_method === 'access_code' && s.access_code.trim().length < 4,
  }));
  const valid = problems.every((p) => !Object.values(p).some(Boolean));
  const anyEmail = signers.some((s) => s.email.trim());

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setShowErrors(true);
    if (!valid) return;
    setBusy(true); setError('');
    try {
      const created = await api.post<{ id: string }>('/submissions', {
        template_id: id, name: name.trim() || tpl!.name, signing_order: order, message: message.trim() || null, locale,
        expires_in_days: expires ? Number(expires) : null, send_email: sendEmail && session.email_enabled,
        signers: signers.map((s) => ({
          role_id: s.role_id, name: s.name.trim(), phone: s.phone.trim() || null, email: s.email.trim() || null, locale: s.locale,
          auth_method: s.auth_method, access_code: s.auth_method === 'access_code' ? s.access_code.trim() : null, require_id: s.require_id,
        })),
      });
      navigate(`/submissions/${created.id}`, { state: { fresh: true } });
    } catch (err) { setError(errorText(err, t)); setBusy(false); }
  }

  return (
    <Page narrow>
      <Link to={`/templates/${id}`} className="mb-3 inline-flex items-center gap-1.5 text-sm font-medium text-muted hover:text-ink"><ArrowLeft className="size-4 rtl:-scale-x-100" />{t('send.back_to_editor')}</Link>
      <PageHeader title={t('send.title')} text={t('send.subtitle')} />
      <form onSubmit={submit} className="space-y-4" noValidate>
        <div className="card p-5">
          <FormField label={t('send.document_name')} hint={t('send.document_name_hint')}>
            <input className="field-input" dir="auto" maxLength={200} value={name} onChange={(e) => setName(e.target.value)} />
          </FormField>
        </div>

        {signers.map((s, i) => {
          const role = tpl.roles.find((r) => r.id === s.role_id)!;
          const p = showErrors ? problems[i] : { name: false, phone: false, email: false, access_code: false };
          return (
            <div key={s.role_id} className="card p-5" data-testid="signer-card">
              <div className="mb-4 flex items-center gap-2">
                <span className="size-3 rounded-full" style={{ background: roleColor(tpl.roles.indexOf(role)).solid }} aria-hidden />
                <h2 className="font-semibold" dir="auto">{role.name}</h2>
                {signers.length > 1 && order === 'sequential' && <span className="text-[13px] text-muted">· {t('send.signs_nth', { n: i + 1 })}</span>}
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <FormField label={t('send.full_name')} error={p.name ? t('err.required') : undefined}>
                  <input className="field-input" dir="auto" maxLength={120} value={s.name} onChange={(e) => set(i, { name: e.target.value })} name="signer-name" />
                </FormField>
                <FormField label={t('send.language')}>
                  <select className="field-input" value={s.locale} onChange={(e) => set(i, { locale: e.target.value as Locale })} name="signer-locale">
                    {LOCALES.map((l) => <option key={l} value={l}>{LOCALE_NAMES[l]}</option>)}
                  </select>
                </FormField>
                <FormField label={<>{t('send.phone')} <span className="font-normal text-muted">· {t('send.for_whatsapp')}</span></>} error={p.phone ? t('err.phone') : undefined}>
                  <input className="field-input ltr" type="tel" inputMode="tel" placeholder="050-123-4567" maxLength={30} value={s.phone} onChange={(e) => set(i, { phone: e.target.value })} name="signer-phone" />
                </FormField>
                <FormField label={<>{t('common.email')} <span className="font-normal text-muted">· {t('common.optional')}</span></>} error={p.email ? (s.email.trim() ? t('err.email') : t('err.required')) : undefined}>
                  <input className="field-input ltr" type="email" maxLength={200} value={s.email} onChange={(e) => set(i, { email: e.target.value })} name="signer-email" />
                </FormField>
              </div>
              <button type="button" className="mt-4 flex items-center gap-1 text-sm font-medium text-accent hover:underline" onClick={() => set(i, { open: !s.open })} aria-expanded={s.open}>
                <ChevronDown className={cx('size-4 transition-transform', s.open && 'rotate-180')} />{t('send.identity_options')}
              </button>
              {s.open && (
                <div className="mt-3 space-y-3 rounded-lg bg-canvas p-4">
                  <FormField label={t('send.verification')} hint={t(`send.auth_hint.${s.auth_method}`)}>
                    <select className="field-input" value={s.auth_method} onChange={(e) => set(i, { auth_method: e.target.value as AuthMethod })} name="signer-auth">
                      <option value="none">{t('auth.none')}</option>
                      <option value="access_code">{t('auth.access_code')}</option>
                      <option value="email_otp" disabled={!session.email_enabled}>{t('auth.email_otp')}{session.email_enabled ? '' : ` (${t('send.needs_email_setup')})`}</option>
                    </select>
                  </FormField>
                  {s.auth_method === 'access_code' && (
                    <FormField label={t('send.access_code')} error={p.access_code ? t('send.access_code_short') : undefined}>
                      <input className="field-input ltr" maxLength={40} value={s.access_code} onChange={(e) => set(i, { access_code: e.target.value })} name="signer-code" />
                    </FormField>
                  )}
                  <label className="flex items-start gap-2.5 text-sm">
                    <input type="checkbox" className="mt-0.5 size-4 accent-accent" checked={s.require_id} onChange={(e) => set(i, { require_id: e.target.checked })} name="signer-require-id" />
                    <span><span className="font-medium">{t('send.require_id')}</span><span className="hint block">{t('send.require_id_hint')}</span></span>
                  </label>
                </div>
              )}
            </div>
          );
        })}

        <div className="card space-y-4 p-5">
          {signers.length > 1 && (
            <fieldset>
              <legend className="label">{t('send.order')}</legend>
              <div className="grid gap-2 sm:grid-cols-2">
                {(['parallel', 'sequential'] as const).map((o) => (
                  <label key={o} className={cx('flex items-start gap-2.5 rounded-lg border p-3 text-sm', order === o ? 'border-accent bg-accent-soft' : 'border-line-strong')}>
                    <input type="radio" name="order" className="mt-0.5 size-4 accent-accent" checked={order === o} onChange={() => setOrder(o)} />
                    <span><span className="font-medium">{t(`send.order_${o}`)}</span><span className="hint block">{t(`send.order_${o}_hint`)}</span></span>
                  </label>
                ))}
              </div>
            </fieldset>
          )}
          <FormField label={<>{t('send.message')} <span className="font-normal text-muted">· {t('common.optional')}</span></>} hint={t('send.message_hint')}>
            <textarea className="field-input" rows={3} dir="auto" maxLength={1000} value={message} onChange={(e) => setMessage(e.target.value)} />
          </FormField>
          <FormField label={t('send.expires')} className="sm:max-w-xs">
            <select className="field-input" value={expires} onChange={(e) => setExpires(e.target.value)}>
              <option value="">{t('send.expires_never')}</option>
              {[3, 7, 14, 30, 90].map((d) => <option key={d} value={d}>{t('send.expires_days', { n: d })}</option>)}
            </select>
          </FormField>
          {session.email_enabled && anyEmail && (
            <label className="flex items-center gap-2.5 text-sm font-medium">
              <input type="checkbox" className="size-4 accent-accent" checked={sendEmail} onChange={(e) => setSendEmail(e.target.checked)} />
              {t('send.also_email')}
            </label>
          )}
        </div>

        {error && <p className="text-sm text-danger" role="alert">{error}</p>}
        {showErrors && !valid && <p className="text-sm text-danger" role="alert">{t('send.fix_errors')}</p>}
        <div className="flex items-center justify-end gap-3">
          <p className="hint me-auto max-w-sm">{t('send.next_hint')}</p>
          <Button type="submit" variant="primary" size="lg" loading={busy} icon={<Send className="size-5 rtl:-scale-x-100" />} data-testid="create-links">{t('send.create')}</Button>
        </div>
      </form>
    </Page>
  );
}
