import { Suspense, lazy, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, NavLink, Route, Routes, useNavigate } from 'react-router-dom';
import { Copy, FilePlus2, FileSignature, FileText, Files, LayoutTemplate, Link2, LogOut, MoreHorizontal, Pencil, Search, Send, Settings as SettingsIcon, Trash2, Upload } from 'lucide-react';
import type { Field, Role } from '../../shared/types';
import { ApiError, api, errorText } from '../api';
import { useI18n } from '../i18n';
import { SessionCtx, useSession, type Session } from '../session';
import { Badge, Button, Empty, Field as FormField, LanguageSwitch, Logo, Modal, PageLoader, StatusBadge, cx, useCopy, useToast } from '../components/ui';

const Builder = lazy(() => import('./Builder'));
const SendPage = lazy(() => import('./Send'));
const SubmissionPage = lazy(() => import('./Submission'));
const SettingsPage = lazy(() => import('./Settings'));
const ConnectPage = lazy(() => import('./Connect'));

/** The id of an app connection waiting for approval, when the address is /connect?request=<id>. */
const connectRequest = () => (window.location.pathname === '/connect' ? new URLSearchParams(window.location.search).get('request') ?? '' : '');

export default function Admin() {
  const [session, setSession] = useState<Session | null>(null);
  const [failed, setFailed] = useState(false);
  const { setLocale } = useI18n();
  const reload = useCallback(async () => {
    try { setSession(await api.get<Session>('/bootstrap')); setFailed(false); } catch { setFailed(true); }
  }, []);
  useEffect(() => { void reload(); }, [reload]);
  useEffect(() => {
    const onUnauthorized = () => { void reload(); };
    window.addEventListener('dahleh-sign:unauthorized', onUnauthorized);
    return () => window.removeEventListener('dahleh-sign:unauthorized', onUnauthorized);
  }, [reload]);
  // A fresh browser follows the organisation's default language until the person picks one.
  useEffect(() => {
    if (session && !localStorage.getItem('dahleh-sign.locale') && !session.needs_setup) setLocale(session.default_locale, false);
  }, [session, setLocale]);
  useEffect(() => { if (session) document.title = session.org_name; }, [session]);

  if (failed) return <div className="grid min-h-dvh place-items-center"><Button onClick={reload}>Retry</Button></div>;
  if (!session) return <PageLoader />;
  return (
    <SessionCtx.Provider value={{ session, reload }}>
      {session.needs_setup ? <AuthScreen mode="setup" /> : !session.user ? <AuthScreen mode="login" />
        : window.location.pathname === '/connect' ? <Suspense fallback={<PageLoader />}><ConnectPage /></Suspense> : <Shell />}
    </SessionCtx.Provider>
  );
}

function AuthScreen({ mode }: { mode: 'setup' | 'login' }) {
  const { t, locale } = useI18n();
  const { reload, session } = useSession();
  const [form, setForm] = useState({ org_name: '', name: '', email: '', password: '' });
  const [busy, setBusy] = useState(false);
  // A failed Google sign-in comes back as ?auth_error=<code>; show it once and tidy the address bar.
  const [authError] = useState(() => {
    const code = new URLSearchParams(window.location.search).get('auth_error');
    if (code) {
      const rest = new URLSearchParams(window.location.search);
      rest.delete('auth_error');
      window.history.replaceState(null, '', window.location.pathname + (rest.size ? `?${rest}` : ''));
    }
    return code && /^[a-z_]{1,40}$/.test(code) ? code : '';
  });
  const [error, setError] = useState('');
  const shownError = error || (authError ? errorText(new ApiError(400, authError, '', null), t) : '');
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => setForm((f) => ({ ...f, [k]: e.target.value }));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setError('');
    try {
      if (mode === 'setup') await api.post('/setup', { ...form, locale });
      else await api.post('/login', { email: form.email, password: form.password });
      await reload();
    } catch (err) { setError(errorText(err, t)); } finally { setBusy(false); }
  }

  return (
    <div className="flex min-h-dvh flex-col">
      <div className="flex justify-end p-4"><LanguageSwitch compact /></div>
      <main className="mx-auto w-full max-w-sm flex-1 px-4 pb-16 pt-6">
        <div className="mb-6 flex justify-center"><Logo name="Dahleh-Sign" /></div>
        <div className="card p-6">
          <h1 className="text-xl font-semibold">{mode === 'setup' ? t('auth.setup_title') : t('auth.login_title')}</h1>
          <p className="mt-1 text-sm text-muted">{mode === 'setup' ? t('auth.setup_text') : connectRequest() ? t('connect.sign_in_first') : t('auth.login_text')}</p>
          <form onSubmit={submit} className="mt-5 space-y-4">
            {mode === 'setup' && <>
              <FormField label={t('auth.org_name')} hint={t('auth.org_name_hint')}><input className="field-input" required maxLength={80} value={form.org_name} onChange={set('org_name')} dir="auto" name="org_name" /></FormField>
              <FormField label={t('auth.your_name')}><input className="field-input" required maxLength={120} value={form.name} onChange={set('name')} autoComplete="name" dir="auto" name="name" /></FormField>
            </>}
            <FormField label={t('common.email')}><input className="field-input ltr" type="email" required value={form.email} onChange={set('email')} autoComplete="email" name="email" /></FormField>
            <FormField label={t('auth.password')} hint={mode === 'setup' ? t('auth.password_hint') : undefined}>
              <input className="field-input ltr" type="password" required minLength={mode === 'setup' ? 8 : 1} value={form.password} onChange={set('password')} autoComplete={mode === 'setup' ? 'new-password' : 'current-password'} name="password" />
            </FormField>
            {shownError && <p className="text-sm text-danger" role="alert">{shownError}</p>}
            <Button type="submit" variant="primary" size="lg" className="w-full" loading={busy}>{mode === 'setup' ? t('auth.create_account') : t('auth.sign_in')}</Button>
          </form>
          {session.google_enabled && (
            <>
              <div className="my-5 flex items-center gap-3 text-[13px] text-muted"><span className="h-px flex-1 bg-line" />{t('auth.or')}<span className="h-px flex-1 bg-line" /></div>
              <a href={`/api/auth/google${connectRequest() ? `?request=${encodeURIComponent(connectRequest())}` : ''}`} data-testid="google-sign-in"
                className="flex h-12 w-full items-center justify-center gap-3 rounded-lg border border-line-strong bg-white text-[15px] font-medium text-ink shadow-sm transition-colors hover:bg-canvas">
                <GoogleIcon className="size-5" />{t('auth.google')}
              </a>
            </>
          )}
        </div>
        <p className="mt-6 text-center text-[13px]"><a href="/privacy" className="text-muted underline-offset-2 hover:text-ink hover:underline">{t('privacy.link')}</a></p>
      </main>
    </div>
  );
}

function GoogleIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 48 48" className={className} aria-hidden>
      <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
      <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
      <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
      <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
    </svg>
  );
}

function Shell() {
  const { t } = useI18n();
  const { session, reload } = useSession();
  const nav: [string, string, typeof Files][] = [['/', t('nav.documents'), Files], ['/templates', t('nav.templates'), LayoutTemplate], ['/settings', t('nav.settings'), SettingsIcon]];
  const link = ({ isActive }: { isActive: boolean }) => cx('flex h-9 items-center gap-2 rounded-lg px-3 text-sm font-medium transition-colors', isActive ? 'bg-accent-soft text-accent-strong' : 'text-ink-2 hover:bg-ink/5');
  return (
    <div className="min-h-dvh">
      <header className="sticky top-0 z-30 border-b border-line bg-surface">
        <div className="mx-auto flex h-14 max-w-6xl items-center gap-4 px-4">
          <Link to="/" className="min-w-0 max-w-[45%]"><Logo name={session.org_name} /></Link>
          <nav className="hidden flex-1 items-center gap-1 md:flex">
            {nav.map(([to, label, Icon]) => <NavLink key={to} to={to} end={to === '/'} className={link}><Icon className="size-4" aria-hidden />{label}</NavLink>)}
          </nav>
          <div className="ms-auto flex items-center gap-1.5">
            <LanguageSwitch compact />
            <button className="grid size-9 place-items-center rounded-lg text-muted hover:bg-ink/5" title={t('auth.sign_out')} aria-label={t('auth.sign_out')}
              onClick={async () => { await api.post('/logout'); await reload(); }}>
              <LogOut className="size-[18px] rtl:-scale-x-100" />
            </button>
          </div>
        </div>
        <nav className="flex items-center gap-1 overflow-x-auto border-t border-line px-3 py-1.5 md:hidden">
          {nav.map(([to, label, Icon]) => <NavLink key={to} to={to} end={to === '/'} className={link}><Icon className="size-4" aria-hidden />{label}</NavLink>)}
        </nav>
      </header>
      <Suspense fallback={<PageLoader />}>
        <Routes>
          <Route path="/" element={<Documents />} />
          <Route path="/templates" element={<Templates />} />
          <Route path="/templates/:id" element={<Builder />} />
          <Route path="/templates/:id/send" element={<SendPage />} />
          <Route path="/submissions/:id" element={<SubmissionPage />} />
          <Route path="/settings" element={<SettingsPage />} />
          <Route path="*" element={<Page><Empty title={t('common.not_found')} action={<Link to="/" className="font-medium text-accent hover:underline">{t('nav.documents')}</Link>} /></Page>} />
        </Routes>
      </Suspense>
    </div>
  );
}

export function Page({ children, narrow }: { children: ReactNode; narrow?: boolean }) {
  return <main className={cx('mx-auto px-4 py-6 sm:py-8', narrow ? 'max-w-3xl' : 'max-w-6xl')}>{children}</main>;
}

export function PageHeader({ title, text, actions }: { title: ReactNode; text?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0">
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
        {text && <p className="mt-1 text-muted">{text}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

/** File picker + upload that creates a template and opens the field editor. */
function useNewDocument() {
  const { t } = useI18n();
  const toast = useToast();
  const navigate = useNavigate();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const upload = useCallback(async (file: File | undefined | null) => {
    if (!file) return;
    setBusy(true);
    try {
      const form = new FormData();
      form.append('file', file);
      form.append('role_name', t('builder.default_role', { n: 1 }));
      const created = await api.upload<{ id: string }>('/templates', form);
      navigate(`/templates/${created.id}`);
    } catch (e) { toast(errorText(e, t), 'danger'); } finally { setBusy(false); }
  }, [navigate, t, toast]);
  const element = <input ref={input} type="file" accept="application/pdf,image/png,image/jpeg" className="sr-only" data-testid="upload-input"
    onChange={(e) => { void upload(e.target.files?.[0]); e.target.value = ''; }} />;
  return { busy, pick: () => input.current?.click(), upload, element };
}

function DropZone({ onFile, busy, children }: { onFile: (f: File) => void; busy: boolean; children: ReactNode }) {
  const [over, setOver] = useState(false);
  return (
    <div
      onDragOver={(e) => { e.preventDefault(); setOver(true); }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => { e.preventDefault(); setOver(false); const f = e.dataTransfer.files?.[0]; if (f) onFile(f); }}
      className={cx('rounded-xl transition-shadow', over && 'ring-2 ring-accent ring-offset-2', busy && 'pointer-events-none opacity-60')}
    >
      {children}
    </div>
  );
}

interface DocRow { id: string; name: string; status: string; source: string; created_at: string; completed_at: string | null; submitters: { id: string; name: string; status: string; phone: string | null; email: string | null }[] | null }

function Documents() {
  const { t, formatDate } = useI18n();
  const fresh = useNewDocument();
  const [status, setStatus] = useState('');
  const [query, setQuery] = useState('');
  const [data, setData] = useState<{ items: DocRow[]; total: number; counts: Record<string, number> } | null>(null);

  useEffect(() => {
    const handle = window.setTimeout(() => {
      const params = new URLSearchParams();
      if (status) params.set('status', status);
      if (query.trim()) params.set('q', query.trim());
      api.get(`/submissions?${params}`).then(setData, () => {});
    }, query ? 250 : 0);
    return () => window.clearTimeout(handle);
  }, [status, query]);

  const counts = data?.counts ?? {};
  const all = Object.values(counts).reduce((a, b) => a + b, 0);
  const filters: [string, string, number][] = [['', t('docs.all'), all], ...(['pending', 'completed', 'declined', 'expired', 'voided'] as const)
    .filter((s) => s === 'pending' || s === 'completed' || counts[s])
    .map((s): [string, string, number] => [s, t(`status.doc.${s}`), counts[s] ?? 0])];

  return (
    <Page>
      {fresh.element}
      <PageHeader title={t('docs.title')} text={t('docs.subtitle')} actions={
        <Button variant="primary" icon={<FilePlus2 className="size-4" />} loading={fresh.busy} onClick={fresh.pick} data-testid="new-document">{t('docs.new')}</Button>
      } />
      {!data ? <PageLoader /> : all === 0 ? (
        <DropZone onFile={fresh.upload} busy={fresh.busy}>
          <div className="card border-dashed">
            <Empty icon={<FileSignature className="size-7" />} title={t('docs.empty_title')} text={t('docs.empty_text')}
              action={<Button variant="primary" size="lg" icon={<Upload className="size-5" />} loading={fresh.busy} onClick={fresh.pick}>{t('docs.upload')}</Button>} />
          </div>
        </DropZone>
      ) : (
        <>
          <div className="mb-4 flex flex-wrap items-center gap-2">
            <div className="flex flex-wrap gap-1.5">
              {filters.map(([value, label, n]) => (
                <button key={value} onClick={() => setStatus(value)}
                  className={cx('flex h-9 items-center gap-2 rounded-full border px-3.5 text-sm font-medium transition-colors', status === value ? 'border-accent bg-accent text-white' : 'border-line-strong bg-white text-ink-2 hover:bg-canvas')}>
                  {label}<span className={cx('text-xs tabular-nums', status === value ? 'text-white/80' : 'text-muted')}>{n}</span>
                </button>
              ))}
            </div>
            <label className="relative ms-auto w-full sm:w-64">
              <Search className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted" aria-hidden />
              <input className="field-input ps-9" placeholder={t('docs.search')} value={query} onChange={(e) => setQuery(e.target.value)} aria-label={t('docs.search')} />
            </label>
          </div>
          <div className="card divide-y divide-line overflow-hidden">
            {data.items.length === 0 && <Empty title={t('docs.no_results')} />}
            {data.items.map((d) => (
              <Link key={d.id} to={`/submissions/${d.id}`} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3.5 hover:bg-canvas/70">
                <div className="grid size-10 shrink-0 place-items-center rounded-lg bg-accent-soft text-accent"><FileText className="size-5" aria-hidden /></div>
                <div className="min-w-0 flex-1 basis-48">
                  <div className="truncate font-medium" dir="auto">{d.name}</div>
                  <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[13px] text-muted">
                    {(d.submitters ?? []).map((s, i) => (
                      <span key={s.id} className="inline-flex items-center gap-1">
                        {i > 0 && <span aria-hidden>·</span>}
                        <span className={cx('size-1.5 rounded-full', s.status === 'completed' ? 'bg-ok' : s.status === 'declined' ? 'bg-danger' : s.status === 'opened' ? 'bg-accent' : 'bg-line-strong')} aria-hidden />
                        <span dir="auto">{s.name || s.phone || s.email || t('docs.unnamed')}</span>
                      </span>
                    ))}
                  </div>
                </div>
                <div className="text-[13px] text-muted">{formatDate(d.created_at, false)}</div>
                <div className="w-28 text-end"><StatusBadge status={d.status} kind="doc" /></div>
              </Link>
            ))}
          </div>
          {data.total > data.items.length && <p className="hint mt-3 text-center">{t('docs.showing', { n: data.items.length, total: data.total })}</p>}
        </>
      )}
    </Page>
  );
}

interface TemplateRow { id: string; name: string; pages: unknown[]; roles: Role[]; fields: Field[]; share_enabled: boolean; share_url: string; submission_count: number; updated_at: string }

function Templates() {
  const { t } = useI18n();
  const toast = useToast();
  const copy = useCopy();
  const navigate = useNavigate();
  const fresh = useNewDocument();
  const [items, setItems] = useState<TemplateRow[] | null>(null);
  const [menu, setMenu] = useState<string | null>(null);
  const [removing, setRemoving] = useState<TemplateRow | null>(null);
  const load = useCallback(() => api.get<TemplateRow[]>('/templates').then(setItems, () => {}), []);
  useEffect(() => { void load(); }, [load]);

  async function duplicate(tpl: TemplateRow) {
    try { await api.post(`/templates/${tpl.id}/duplicate`, { name: t('tpl.copy_of', { name: tpl.name }) }); await load(); } catch (e) { toast(errorText(e, t), 'danger'); }
  }

  return (
    <Page>
      {fresh.element}
      <PageHeader title={t('tpl.title')} text={t('tpl.subtitle')} actions={
        <Button variant="primary" icon={<Upload className="size-4" />} loading={fresh.busy} onClick={fresh.pick}>{t('docs.upload')}</Button>
      } />
      {!items ? <PageLoader /> : items.length === 0 ? (
        <DropZone onFile={fresh.upload} busy={fresh.busy}>
          <div className="card border-dashed"><Empty icon={<LayoutTemplate className="size-7" />} title={t('tpl.empty_title')} text={t('tpl.empty_text')}
            action={<Button variant="primary" size="lg" icon={<Upload className="size-5" />} loading={fresh.busy} onClick={fresh.pick}>{t('docs.upload')}</Button>} /></div>
        </DropZone>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {items.map((tpl) => {
            const signers = tpl.roles.filter((r) => tpl.fields.some((f) => f.role === r.id)).length;
            return (
              <div key={tpl.id} className="card flex flex-col p-4">
                <div className="flex items-start gap-3">
                  <div className="grid size-10 shrink-0 place-items-center rounded-lg bg-accent-soft text-accent"><FileText className="size-5" aria-hidden /></div>
                  <div className="min-w-0 flex-1">
                    <Link to={`/templates/${tpl.id}`} className="block truncate font-medium hover:underline" dir="auto">{tpl.name}</Link>
                    <div className="mt-0.5 text-[13px] text-muted">{t('tpl.meta', { pages: tpl.pages.length, fields: tpl.fields.length, signers })}</div>
                  </div>
                  <div className="relative">
                    <button className="grid size-8 place-items-center rounded-lg text-muted hover:bg-ink/5" onClick={() => setMenu(menu === tpl.id ? null : tpl.id)} aria-label={t('common.more')}>
                      <MoreHorizontal className="size-5" />
                    </button>
                    {menu === tpl.id && <>
                      <div className="fixed inset-0 z-10" onClick={() => setMenu(null)} />
                      <div className="absolute end-0 z-20 mt-1 w-48 rounded-xl border border-line bg-surface p-1 shadow-pop animate-pop" onClick={() => setMenu(null)}>
                        <button className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-start text-sm hover:bg-canvas" onClick={() => duplicate(tpl)}><Copy className="size-4 text-muted" />{t('tpl.duplicate')}</button>
                        <button className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-start text-sm text-danger hover:bg-danger-soft" onClick={() => setRemoving(tpl)}><Trash2 className="size-4" />{t('common.delete')}</button>
                      </div>
                    </>}
                  </div>
                </div>
                <div className="mt-3 flex flex-wrap gap-1.5">
                  {tpl.fields.length === 0 && <Badge tone="warn">{t('tpl.no_fields')}</Badge>}
                  {tpl.submission_count > 0 && <Badge>{t('tpl.sent_count', { n: tpl.submission_count })}</Badge>}
                  {tpl.share_enabled && <button onClick={() => copy(tpl.share_url, t('share.link_copied'))} title={t('tpl.copy_public_link')}><Badge tone="accent"><Link2 className="size-3" />{t('tpl.public_link')}</Badge></button>}
                </div>
                <div className="mt-4 flex gap-2">
                  <Button variant="primary" size="sm" className="flex-1" icon={<Send className="size-4 rtl:-scale-x-100" />} disabled={tpl.fields.length === 0} onClick={() => navigate(`/templates/${tpl.id}/send`)}>{t('tpl.send')}</Button>
                  <Button size="sm" className="flex-1" icon={<Pencil className="size-4" />} onClick={() => navigate(`/templates/${tpl.id}`)}>{t('tpl.edit')}</Button>
                </div>
              </div>
            );
          })}
        </div>
      )}
      {removing && (
        <Modal title={t('tpl.delete_title')} onClose={() => setRemoving(null)} footer={<>
          <Button variant="ghost" onClick={() => setRemoving(null)}>{t('common.cancel')}</Button>
          <Button variant="danger" onClick={async () => { await api.del(`/templates/${removing.id}`); setRemoving(null); await load(); }}>{t('common.delete')}</Button>
        </>}>
          <p className="text-sm text-muted">{t('tpl.delete_text', { name: removing.name })}</p>
        </Modal>
      )}
    </Page>
  );
}
