import { useEffect, useState } from 'react';
import { Check, FileDown, FileSearch, Link2Off, PlugZap, Send } from 'lucide-react';
import { api, errorText } from '../api';
import { useI18n } from '../i18n';
import { useSession } from '../session';
import { Button, LanguageSwitch, Logo, PageLoader } from '../components/ui';

interface Pending { client_name: string; redirect_host: string; local: boolean }

/** An app may only take the person to a web address; anything else is never followed. */
const leave = (url: string) => { if (/^https?:\/\//i.test(url)) window.location.assign(url); };

/**
 * Approval screen for an AI app (such as Claude) that asks to connect to this account.
 * It is reached from the app itself, at /connect?request=<id>, and needs a signed-in person.
 */
export default function ConnectPage() {
  const { t } = useI18n();
  const { session } = useSession();
  const id = new URLSearchParams(window.location.search).get('request') ?? '';
  const [pending, setPending] = useState<Pending | null>(null);
  const [gone, setGone] = useState(false);
  const [busy, setBusy] = useState<'' | 'approve' | 'deny'>('');
  const [done, setDone] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => { api.get<Pending>(`/oauth/requests/${encodeURIComponent(id)}`).then(setPending, () => setGone(true)); }, [id]);
  useEffect(() => { document.title = `${t('connect.title_short')} · ${session.org_name}`; }, [t, session.org_name]);

  async function answer(kind: 'approve' | 'deny') {
    setBusy(kind); setError('');
    try {
      const { redirect } = await api.post<{ redirect: string }>(`/oauth/requests/${encodeURIComponent(id)}/${kind}`, {});
      setDone(true);
      leave(redirect);
    } catch (err) { setError(errorText(err, t)); setBusy(''); }
  }

  const app = pending?.client_name.trim() || t('connect.unnamed_app');
  return (
    <div className="flex min-h-dvh flex-col">
      <div className="flex justify-end p-4"><LanguageSwitch compact /></div>
      <main className="mx-auto w-full max-w-md flex-1 px-4 pb-16 pt-6">
        <div className="mb-6 flex justify-center"><Logo name={session.org_name} /></div>
        {gone ? (
          <div className="card px-6 py-9 text-center" data-testid="connect-gone">
            <div className="mx-auto mb-4 grid size-14 place-items-center rounded-full bg-ink/5 text-ink-2"><Link2Off className="size-7" /></div>
            <h1 className="text-xl font-semibold">{t('connect.gone_title')}</h1>
            <p className="mx-auto mt-2 max-w-sm text-muted">{t('connect.gone_text')}</p>
          </div>
        ) : !pending ? <PageLoader /> : (
          <div className="card p-6" data-testid="connect-card">
            <div className="mb-4 grid size-12 place-items-center rounded-xl bg-accent-soft text-accent-strong"><PlugZap className="size-6" /></div>
            <h1 className="text-xl font-semibold" dir="auto">{t('connect.title', { app, org: session.org_name })}</h1>
            <p className="mt-1.5 text-sm text-muted">{t('connect.as', { name: session.user?.name ?? '', email: session.user?.email ?? '' })}</p>

            <p className="mt-5 text-sm font-medium">{t('connect.can', { app })}</p>
            <ul className="mt-2 space-y-2.5 text-sm text-ink-2">
              <li className="flex gap-2.5"><Send className="mt-0.5 size-4 shrink-0 text-accent" aria-hidden />{t('connect.can_send')}</li>
              <li className="flex gap-2.5"><FileSearch className="mt-0.5 size-4 shrink-0 text-accent" aria-hidden />{t('connect.can_read')}</li>
              <li className="flex gap-2.5"><FileDown className="mt-0.5 size-4 shrink-0 text-accent" aria-hidden />{t('connect.can_download')}</li>
            </ul>

            <p className="mt-5 rounded-lg bg-canvas px-3.5 py-3 text-[13px] leading-relaxed text-ink-2" data-testid="connect-destination">
              {pending.local ? t('connect.returns_local') : <>{t('connect.returns')} <b className="ltr font-semibold text-ink">{pending.redirect_host}</b>. {t('connect.returns_check')}</>}
            </p>

            {error && <p className="mt-4 text-sm text-danger" role="alert">{error}</p>}
            {done ? (
              <p className="mt-5 flex items-center gap-2 text-sm text-ok"><Check className="size-4" aria-hidden />{t('connect.returning')}</p>
            ) : (
              <div className="mt-6 flex flex-col gap-2.5 sm:flex-row-reverse">
                <Button variant="primary" size="lg" className="w-full sm:flex-1" loading={busy === 'approve'} disabled={!!busy} onClick={() => answer('approve')} data-testid="connect-allow">{t('connect.allow')}</Button>
                <Button size="lg" className="w-full sm:flex-1" loading={busy === 'deny'} disabled={!!busy} onClick={() => answer('deny')} data-testid="connect-deny">{t('common.cancel')}</Button>
              </div>
            )}
            <p className="hint mt-4">{t('connect.revoke_hint')}</p>
          </div>
        )}
      </main>
    </div>
  );
}
