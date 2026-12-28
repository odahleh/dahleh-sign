import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { BadgeCheck, Bot, Building2, Copy, KeyRound, Mail, Plus, ShieldCheck, Trash2, Upload, Users } from 'lucide-react';
import { LOCALES, LOCALE_NAMES, type Locale } from '../../shared/types';
import { api, errorText } from '../api';
import { useI18n } from '../i18n';
import { useSession } from '../session';
import { Badge, Button, Field as FormField, Modal, PageLoader, cx, useCopy, useToast } from '../components/ui';
import { Page, PageHeader } from './Admin';

interface SettingsData {
  org_name: string; default_locale: Locale; country_code: string; timezone: string; webhook_url: string; webhook_secret: string;
  contact_email: string; privacy_text: string;
  smtp: { host: string; port: number; secure: boolean; user: string; from: string; has_pass: boolean } | null;
  email_enabled: boolean; email_from_env: boolean; base_url: string; base_url_configured: boolean; secrets_encrypted: boolean;
  seal: { subject: string; issuer: string; self_signed: boolean; not_before: string; not_after: string; fingerprint_sha256: string; source: string };
  users: { id: string; name: string; email: string; role: string }[];
  api_keys: { id: string; name: string; created_at: string; last_used_at: string | null }[];
  connections: { id: string; client_name: string; redirect_host: string; created_at: string; last_used_at: string | null }[];
}

type Tab = 'general' | 'email' | 'legal' | 'agents' | 'team';

function Section({ title, text, children }: { title: string; text?: ReactNode; children: ReactNode }) {
  return (
    <section className="card p-5">
      <h2 className="font-semibold">{title}</h2>
      {text && <p className="mt-1 text-sm text-muted">{text}</p>}
      <div className="mt-4">{children}</div>
    </section>
  );
}

function CodeBlock({ children }: { children: string }) {
  const copy = useCopy();
  return (
    <div className="relative">
      <pre className="ltr mono overflow-x-auto whitespace-pre rounded-lg bg-ink px-4 py-3 pe-12 text-[13px] leading-relaxed text-white/90">{children}</pre>
      <button className="absolute right-2 top-2 grid size-8 place-items-center rounded-md text-white/70 hover:bg-white/10 hover:text-white" onClick={() => copy(children)} aria-label="Copy"><Copy className="size-4" /></button>
    </div>
  );
}

export default function SettingsPage() {
  const { t, formatDate } = useI18n();
  const { session, reload } = useSession();
  const toast = useToast();
  const copy = useCopy();
  const [tab, setTab] = useState<Tab>('general');
  const [data, setData] = useState<SettingsData | null>(null);
  const load = useCallback(() => api.get<SettingsData>('/settings').then(setData, () => {}), []);
  useEffect(() => { void load(); }, [load]);

  const [general, setGeneral] = useState({ org_name: '', default_locale: 'en' as Locale, country_code: '972', timezone: 'Asia/Jerusalem' });
  const [smtp, setSmtp] = useState({ host: '', port: 587, secure: false, user: '', pass: '', from: '' });
  const [webhook, setWebhook] = useState('');
  const [privacy, setPrivacy] = useState({ contact_email: '', privacy_text: '' });
  const [testTo, setTestTo] = useState(session.user?.email ?? '');
  const [busy, setBusy] = useState('');
  const [newKey, setNewKey] = useState<string | null>(null);
  const [keyName, setKeyName] = useState('');
  const [userForm, setUserForm] = useState<{ name: string; email: string; password: string } | null>(null);
  const [p12, setP12] = useState<{ file: File | null; passphrase: string } | null>(null);
  const [pw, setPw] = useState({ current_password: '', new_password: '' });

  useEffect(() => {
    if (!data) return;
    setGeneral({ org_name: data.org_name, default_locale: data.default_locale, country_code: data.country_code, timezone: data.timezone });
    setPrivacy({ contact_email: data.contact_email, privacy_text: data.privacy_text });
    setSmtp({ host: data.smtp?.host ?? '', port: data.smtp?.port ?? 587, secure: data.smtp?.secure ?? false, user: data.smtp?.user ?? '', pass: '', from: data.smtp?.from ?? '' });
    setWebhook(data.webhook_url);
  }, [data]);

  if (!data) return <PageLoader />;

  async function run(key: string, fn: () => Promise<unknown>, okMessage = t('settings.saved')) {
    setBusy(key);
    try { await fn(); toast(okMessage); } catch (e) { toast(errorText(e, t), 'danger'); } finally { setBusy(''); }
  }
  const saveSettings = (key: string, patch: object) => run(key, async () => { setData(await api.put<SettingsData>('/settings', patch)); await reload(); });

  const tabs: [Tab, string, typeof Mail][] = [
    ['general', t('settings.tab_general'), Building2], ['email', t('settings.tab_email'), Mail], ['legal', t('settings.tab_legal'), ShieldCheck],
    ['agents', t('settings.tab_agents'), Bot], ['team', t('settings.tab_team'), Users],
  ];
  const mcpUrl = `${data.base_url}/mcp`;
  const keyShown = newKey ?? 'ds_YOUR_API_KEY';

  return (
    <Page narrow>
      <PageHeader title={t('nav.settings')} />
      <div className="mb-4 flex gap-1 overflow-x-auto rounded-xl bg-ink/5 p-1" role="tablist">
        {tabs.map(([id, label, Icon]) => (
          <button key={id} role="tab" aria-selected={tab === id} onClick={() => setTab(id)} data-testid={`tab-${id}`}
            className={cx('flex h-9 flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg px-3 text-sm font-medium transition-colors', tab === id ? 'bg-white text-ink shadow-card' : 'text-muted hover:text-ink')}>
            <Icon className="size-4" aria-hidden />{label}
          </button>
        ))}
      </div>

      <div className="space-y-4">
        {tab === 'general' && <>
          <Section title={t('settings.organisation')} text={t('settings.organisation_text')}>
            <form className="grid gap-4 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); void saveSettings('general', general); }}>
              <FormField label={t('auth.org_name')} className="sm:col-span-2"><input className="field-input" dir="auto" required maxLength={80} value={general.org_name} onChange={(e) => setGeneral({ ...general, org_name: e.target.value })} /></FormField>
              <FormField label={t('settings.default_language')} hint={t('settings.default_language_hint')}>
                <select className="field-input" value={general.default_locale} onChange={(e) => setGeneral({ ...general, default_locale: e.target.value as Locale })}>
                  {LOCALES.map((l) => <option key={l} value={l}>{LOCALE_NAMES[l]}</option>)}
                </select>
              </FormField>
              <FormField label={t('settings.country_code')} hint={t('settings.country_code_hint')}>
                <div className="relative"><span className="ltr pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted">+</span>
                  <input className="field-input ltr pl-6" inputMode="numeric" pattern="\d{1,4}" required value={general.country_code} onChange={(e) => setGeneral({ ...general, country_code: e.target.value.replace(/\D/g, '') })} /></div>
              </FormField>
              <FormField label={t('settings.timezone')} hint={t('settings.timezone_hint')} className="sm:col-span-2">
                <input className="field-input ltr" required value={general.timezone} onChange={(e) => setGeneral({ ...general, timezone: e.target.value })} />
              </FormField>
              <div className="sm:col-span-2"><Button type="submit" variant="primary" loading={busy === 'general'}>{t('common.save')}</Button></div>
            </form>
          </Section>
          <Section title={t('settings.privacy_title')} text={t('settings.privacy_text')}>
            <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void saveSettings('privacy', privacy); }}>
              <div>
                <div className="label">{t('settings.privacy_url')}</div>
                <div className="flex gap-2">
                  <input readOnly className="field-input ltr mono" value={`${data.base_url}/privacy`} onFocus={(e) => e.target.select()} data-testid="privacy-url" />
                  <Button type="button" icon={<Copy className="size-4" />} onClick={() => copy(`${data.base_url}/privacy`)}>{t('common.copy')}</Button>
                </div>
              </div>
              <FormField label={t('settings.contact_email')} hint={t('settings.contact_email_hint')}>
                <input className="field-input ltr" type="email" maxLength={200} value={privacy.contact_email} onChange={(e) => setPrivacy({ ...privacy, contact_email: e.target.value })} data-testid="contact-email" />
              </FormField>
              <FormField label={<>{t('settings.privacy_custom')} <span className="font-normal text-muted">· {t('common.optional')}</span></>} hint={t('settings.privacy_custom_hint')}>
                <textarea className="field-input" rows={5} dir="auto" maxLength={30000} value={privacy.privacy_text} onChange={(e) => setPrivacy({ ...privacy, privacy_text: e.target.value })} />
              </FormField>
              <Button type="submit" variant="primary" loading={busy === 'privacy'}>{t('common.save')}</Button>
            </form>
          </Section>
          <Section title={t('settings.account')} text={session.user?.email}>
            <form className="grid gap-4 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); void run('pw', async () => { await api.put('/me', pw); setPw({ current_password: '', new_password: '' }); await reload(); }); }}>
              {session.user?.has_password === false
                ? <p className="hint self-center">{t('settings.no_password_hint')}</p>
                : <FormField label={t('settings.current_password')}><input className="field-input ltr" type="password" required autoComplete="current-password" value={pw.current_password} onChange={(e) => setPw({ ...pw, current_password: e.target.value })} /></FormField>}
              <FormField label={t('settings.new_password')} hint={t('auth.password_hint')}><input className="field-input ltr" type="password" required minLength={8} autoComplete="new-password" value={pw.new_password} onChange={(e) => setPw({ ...pw, new_password: e.target.value })} /></FormField>
              <div className="sm:col-span-2"><Button type="submit" loading={busy === 'pw'}>{t('settings.change_password')}</Button></div>
            </form>
          </Section>
        </>}

        {tab === 'email' && (
          <Section title={t('settings.email_title')} text={t('settings.email_text')}>
            <div className="mb-4">{data.email_enabled ? <Badge tone="ok" dot>{data.email_from_env ? t('settings.email_env') : t('settings.email_on')}</Badge> : <Badge tone="neutral" dot>{t('settings.email_off')}</Badge>}</div>
            <form className="grid gap-4 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); void saveSettings('smtp', { smtp: smtp.host ? smtp : null }); }}>
              <FormField label={t('settings.smtp_host')}><input className="field-input ltr" placeholder="smtp.example.com" value={smtp.host} onChange={(e) => setSmtp({ ...smtp, host: e.target.value })} /></FormField>
              <FormField label={t('settings.smtp_port')}><input className="field-input ltr" type="number" min={1} max={65535} value={smtp.port} onChange={(e) => setSmtp({ ...smtp, port: Number(e.target.value), secure: Number(e.target.value) === 465 })} /></FormField>
              <FormField label={t('settings.smtp_user')}><input className="field-input ltr" autoComplete="off" value={smtp.user} onChange={(e) => setSmtp({ ...smtp, user: e.target.value })} /></FormField>
              <FormField label={t('auth.password')} hint={data.smtp?.has_pass ? t('settings.smtp_pass_kept') : undefined}><input className="field-input ltr" type="password" autoComplete="new-password" value={smtp.pass} onChange={(e) => setSmtp({ ...smtp, pass: e.target.value })} /></FormField>
              <FormField label={t('settings.smtp_from')} className="sm:col-span-2"><input className="field-input ltr" type="email" placeholder="sign@example.com" value={smtp.from} onChange={(e) => setSmtp({ ...smtp, from: e.target.value })} /></FormField>
              <div className="sm:col-span-2"><Button type="submit" variant="primary" loading={busy === 'smtp'}>{t('common.save')}</Button></div>
            </form>
            {data.email_enabled && (
              <form className="mt-5 flex flex-wrap items-end gap-2 border-t border-line pt-4" onSubmit={(e) => { e.preventDefault(); void run('test', () => api.post('/settings/test-email', { to: testTo }), t('settings.test_sent')); }}>
                <FormField label={t('settings.test_email')} className="min-w-0 flex-1 basis-56"><input className="field-input ltr" type="email" required value={testTo} onChange={(e) => setTestTo(e.target.value)} /></FormField>
                <Button type="submit" loading={busy === 'test'}>{t('settings.send_test')}</Button>
              </form>
            )}
          </Section>
        )}

        {tab === 'legal' && <>
          <Section title={t('settings.legal_title')} text={t('settings.legal_intro')}>
            <ul className="space-y-3 text-sm">
              {(['basic', 'secure', 'certified'] as const).map((level) => (
                <li key={level} className="flex gap-3 rounded-lg border border-line p-3.5">
                  <BadgeCheck className={cx('mt-0.5 size-5 shrink-0', level === 'certified' ? 'text-muted' : 'text-ok')} aria-hidden />
                  <div><div className="font-medium">{t(`settings.legal_${level}_title`)}</div><p className="mt-0.5 text-muted">{t(`settings.legal_${level}_text`)}</p></div>
                </li>
              ))}
            </ul>
            <p className="hint mt-4">{t('settings.legal_disclaimer')}</p>
          </Section>
          <Section title={t('settings.seal_title')} text={t('settings.seal_text')}>
            <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
              <div className="sm:col-span-2"><dt className="text-[13px] text-muted">{t('settings.seal_subject')}</dt><dd className="ltr">{data.seal.subject}</dd></div>
              <div><dt className="text-[13px] text-muted">{t('settings.seal_type')}</dt><dd>{data.seal.self_signed ? <Badge tone="warn">{t('settings.seal_self_signed')}</Badge> : <Badge tone="ok">{t('settings.seal_ca', { issuer: data.seal.issuer })}</Badge>}</dd></div>
              <div><dt className="text-[13px] text-muted">{t('settings.seal_valid_until')}</dt><dd>{formatDate(data.seal.not_after, false)}</dd></div>
              <div className="sm:col-span-2"><dt className="text-[13px] text-muted">SHA-256</dt><dd className="ltr mono break-all">{data.seal.fingerprint_sha256}</dd></div>
            </dl>
            <div className="mt-4 flex flex-wrap gap-2 border-t border-line pt-4">
              <Button icon={<Upload className="size-4" />} onClick={() => setP12({ file: null, passphrase: '' })}>{t('settings.seal_upload')}</Button>
            </div>
            {!data.secrets_encrypted && <p className="mt-4 rounded-lg bg-warn-soft px-3 py-2 text-sm text-warn">{t('settings.secret_warning')}</p>}
          </Section>
        </>}

        {tab === 'agents' && <>
          <Section title={t('settings.claude_title')} text={t('settings.claude_text')}>
            <div className="space-y-4 text-sm">
              <div>
                <div className="label">{t('settings.claude_url')}</div>
                <div className="flex gap-2">
                  <input readOnly className="field-input ltr mono" value={mcpUrl} onFocus={(e) => e.target.select()} data-testid="connector-url" />
                  <Button icon={<Copy className="size-4" />} onClick={() => copy(mcpUrl)}>{t('common.copy')}</Button>
                </div>
              </div>
              <ol className="list-decimal space-y-1.5 ps-5 text-ink-2">
                <li>{t('settings.claude_step1')}</li>
                <li>{t('settings.claude_step2')}</li>
                <li>{t('settings.claude_step3')}</li>
              </ol>
              {!data.base_url.startsWith('https://') && <p className="rounded-lg bg-warn-soft px-3 py-2 text-warn">{t('settings.claude_https')}</p>}
              <div>
                <div className="label">{t('settings.connections')}</div>
                {data.connections.length === 0 ? <p className="text-muted">{t('settings.connections_none')}</p> : (
                  <ul className="divide-y divide-line rounded-lg border border-line" data-testid="connections">
                    {data.connections.map((c) => (
                      <li key={c.id} className="flex items-center gap-3 px-3 py-2.5">
                        <Bot className="size-4 shrink-0 text-muted" aria-hidden />
                        <span className="min-w-0 flex-1 truncate"><span className="font-medium" dir="auto">{c.client_name || t('connect.unnamed_app')}</span> <span className="ltr text-[13px] text-muted">{c.redirect_host}</span></span>
                        <span className="text-[13px] text-muted">{c.last_used_at ? t('settings.key_last_used', { date: formatDate(c.last_used_at) }) : t('settings.key_never_used')}</span>
                        <Button size="sm" onClick={() => run('conn', async () => { await api.del(`/oauth/connections/${c.id}`); await load(); }, t('settings.connection_removed'))}>{t('settings.disconnect')}</Button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          </Section>
          <Section title={t('settings.keys_title')} text={t('settings.keys_text')}>
            {data.api_keys.length > 0 && (
              <ul className="mb-4 divide-y divide-line rounded-lg border border-line">
                {data.api_keys.map((k) => (
                  <li key={k.id} className="flex items-center gap-3 px-3 py-2.5 text-sm">
                    <KeyRound className="size-4 shrink-0 text-muted" aria-hidden />
                    <span className="min-w-0 flex-1 truncate font-medium" dir="auto">{k.name}</span>
                    <span className="text-[13px] text-muted">{k.last_used_at ? t('settings.key_last_used', { date: formatDate(k.last_used_at) }) : t('settings.key_never_used')}</span>
                    <button className="grid size-8 place-items-center rounded-md text-muted hover:bg-danger-soft hover:text-danger" aria-label={t('common.delete')}
                      onClick={() => run('key', async () => { await api.del(`/api-keys/${k.id}`); await load(); }, t('settings.key_deleted'))}><Trash2 className="size-4" /></button>
                  </li>
                ))}
              </ul>
            )}
            <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); void run('newkey', async () => { const r = await api.post<{ token: string }>('/api-keys', { name: keyName }); setNewKey(r.token); setKeyName(''); await load(); }, t('settings.key_created')); }}>
              <FormField label={t('settings.key_name')} className="min-w-0 flex-1 basis-56"><input className="field-input" dir="auto" required maxLength={60} placeholder={t('settings.key_name_placeholder')} value={keyName} onChange={(e) => setKeyName(e.target.value)} data-testid="key-name" /></FormField>
              <Button type="submit" variant="primary" icon={<Plus className="size-4" />} loading={busy === 'newkey'} data-testid="create-key">{t('settings.key_create')}</Button>
            </form>
            {newKey && (
              <div className="mt-4 rounded-lg border border-accent-line bg-accent-soft p-3.5">
                <p className="text-sm font-medium text-accent-strong">{t('settings.key_once')}</p>
                <div className="mt-2 flex gap-2"><input readOnly className="field-input ltr mono" value={newKey} onFocus={(e) => e.target.select()} data-testid="new-key" /><Button icon={<Copy className="size-4" />} onClick={() => copy(newKey)}>{t('common.copy')}</Button></div>
              </div>
            )}
          </Section>
          <Section title={t('settings.mcp_title')} text={t('settings.mcp_text')}>
            <div className="space-y-4 text-sm">
              <div><div className="label">{t('settings.mcp_url')}</div><CodeBlock>{mcpUrl}</CodeBlock></div>
              <div><div className="label">Claude Code</div><CodeBlock>{`claude mcp add --transport http dahleh-sign ${mcpUrl} \\\n  --header "Authorization: Bearer ${keyShown}"`}</CodeBlock></div>
              <div><div className="label">{t('settings.mcp_no_headers')}</div><CodeBlock>{`${mcpUrl}/${keyShown}`}</CodeBlock><p className="hint mt-1.5">{t('settings.mcp_no_headers_hint')}</p></div>
              <div><div className="label">{t('settings.rest_example')}</div><CodeBlock>{`curl -X POST ${data.base_url}/api/v1/documents \\\n  -H "Authorization: Bearer ${keyShown}" \\\n  -F file=@contract.pdf \\\n  -F 'payload={"signers":[{"name":"Ahmad Mansour","phone":"054-1234567","locale":"ar"}]}'`}</CodeBlock></div>
              <p className="text-muted">{t('settings.docs_links')} <a className="font-medium text-accent hover:underline" href="/llms.txt" target="_blank" rel="noreferrer">llms.txt</a> · <a className="font-medium text-accent hover:underline" href="/api/openapi.json" target="_blank" rel="noreferrer">OpenAPI</a></p>
              {!data.base_url_configured && <p className="rounded-lg bg-warn-soft px-3 py-2 text-warn">{t('settings.base_url_warning')}</p>}
            </div>
          </Section>
          <Section title={t('settings.webhook_title')} text={t('settings.webhook_text')}>
            <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void saveSettings('webhook', { webhook_url: webhook.trim() }); }}>
              <FormField label={t('settings.webhook_url')}><input className="field-input ltr" type="url" placeholder="https://example.com/hooks/dahleh-sign" value={webhook} onChange={(e) => setWebhook(e.target.value)} /></FormField>
              <FormField label={t('settings.webhook_secret')} hint={t('settings.webhook_secret_hint')}>
                <div className="flex gap-2"><input readOnly className="field-input ltr mono" value={data.webhook_secret} onFocus={(e) => e.target.select()} /><Button icon={<Copy className="size-4" />} onClick={() => copy(data.webhook_secret)}>{t('common.copy')}</Button></div>
              </FormField>
              <Button type="submit" variant="primary" loading={busy === 'webhook'}>{t('common.save')}</Button>
            </form>
          </Section>
        </>}

        {tab === 'team' && (
          <Section title={t('settings.team_title')} text={t('settings.team_text')}>
            <ul className="divide-y divide-line rounded-lg border border-line">
              {data.users.map((u) => (
                <li key={u.id} className="flex items-center gap-3 px-3 py-2.5 text-sm">
                  <span className="grid size-8 shrink-0 place-items-center rounded-full bg-accent-soft text-[13px] font-semibold text-accent">{u.name.slice(0, 1).toUpperCase()}</span>
                  <span className="min-w-0 flex-1"><span className="block truncate font-medium" dir="auto">{u.name}</span><span className="ltr block truncate text-[13px] text-muted">{u.email}</span></span>
                  {u.id === session.user?.id ? <Badge>{t('settings.you')}</Badge> : (
                    <button className="grid size-8 place-items-center rounded-md text-muted hover:bg-danger-soft hover:text-danger" aria-label={t('common.delete')}
                      onClick={() => run('user', async () => setData(await api.del<SettingsData>(`/users/${u.id}`)), t('settings.user_removed'))}><Trash2 className="size-4" /></button>
                  )}
                </li>
              ))}
            </ul>
            <Button className="mt-4" icon={<Plus className="size-4" />} onClick={() => setUserForm({ name: '', email: '', password: '' })}>{t('settings.add_user')}</Button>
          </Section>
        )}
      </div>

      {userForm && (
        <Modal title={t('settings.add_user')} onClose={() => setUserForm(null)} footer={<>
          <Button variant="ghost" onClick={() => setUserForm(null)}>{t('common.cancel')}</Button>
          <Button variant="primary" loading={busy === 'adduser'} onClick={() => run('adduser', async () => { setData(await api.post<SettingsData>('/users', userForm)); setUserForm(null); }, t('settings.user_added'))}>{t('settings.add_user')}</Button>
        </>}>
          <div className="space-y-4">
            <FormField label={t('send.full_name')}><input className="field-input" dir="auto" value={userForm.name} onChange={(e) => setUserForm({ ...userForm, name: e.target.value })} /></FormField>
            <FormField label={t('common.email')}><input className="field-input ltr" type="email" value={userForm.email} onChange={(e) => setUserForm({ ...userForm, email: e.target.value })} /></FormField>
            <FormField label={session.google_enabled ? <>{t('auth.password')} <span className="font-normal text-muted">· {t('common.optional')}</span></> : t('auth.password')} hint={session.google_enabled ? t('settings.user_password_optional') : t('auth.password_hint')}><input className="field-input ltr" type="password" autoComplete="new-password" value={userForm.password} onChange={(e) => setUserForm({ ...userForm, password: e.target.value })} /></FormField>
          </div>
        </Modal>
      )}

      {p12 && (
        <Modal title={t('settings.seal_upload')} onClose={() => setP12(null)} footer={<>
          <Button variant="ghost" onClick={() => setP12(null)}>{t('common.cancel')}</Button>
          <Button variant="primary" disabled={!p12.file} loading={busy === 'p12'} onClick={() => run('p12', async () => {
            const form = new FormData();
            form.append('file', p12.file!);
            form.append('passphrase', p12.passphrase);
            setData(await api.upload<SettingsData>('/settings/seal', form));
            setP12(null);
          })}>{t('common.save')}</Button>
        </>}>
          <p className="mb-4 text-sm text-muted">{t('settings.seal_upload_text')}</p>
          <div className="space-y-4">
            <FormField label={t('settings.seal_file')}><input type="file" accept=".p12,.pfx,application/x-pkcs12" className="block w-full text-sm file:me-3 file:h-9 file:rounded-lg file:border file:border-line-strong file:bg-white file:px-3 file:text-sm file:font-medium" onChange={(e) => setP12({ ...p12, file: e.target.files?.[0] ?? null })} /></FormField>
            <FormField label={t('auth.password')}><input className="field-input ltr" type="password" autoComplete="off" value={p12.passphrase} onChange={(e) => setP12({ ...p12, passphrase: e.target.value })} /></FormField>
          </div>
        </Modal>
      )}
    </Page>
  );
}
