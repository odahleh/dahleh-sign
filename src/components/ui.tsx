import { createContext, useCallback, useContext, useEffect, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { Check, ChevronDown, Globe, Loader2, X } from 'lucide-react';
import { LOCALES, LOCALE_NAMES, type Locale } from '../../shared/types';
import { useI18n } from '../i18n';

export const cx = (...parts: (string | false | null | undefined)[]) => parts.filter(Boolean).join(' ');

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'whatsapp';
const VARIANTS: Record<Variant, string> = {
  primary: 'bg-accent text-white hover:bg-accent-strong shadow-sm disabled:bg-accent/40',
  secondary: 'bg-white text-ink border border-line-strong hover:bg-canvas disabled:text-muted',
  ghost: 'text-ink-2 hover:bg-ink/5 disabled:text-muted/60',
  danger: 'bg-white text-danger border border-danger/30 hover:bg-danger-soft',
  whatsapp: 'bg-[#128c4b] text-white hover:bg-[#0e7540] shadow-sm',
};

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: 'sm' | 'md' | 'lg';
  loading?: boolean;
  icon?: ReactNode;
}

export function Button({ variant = 'secondary', size = 'md', loading, icon, children, className, disabled, type = 'button', ...rest }: ButtonProps) {
  return (
    <button
      type={type}
      disabled={disabled || loading}
      className={cx(
        'inline-flex items-center justify-center gap-2 rounded-lg font-medium whitespace-nowrap transition-colors select-none',
        size === 'sm' ? 'h-8 px-2.5 text-[13px]' : size === 'lg' ? 'h-12 px-5 text-base' : 'h-10 px-3.5 text-sm',
        VARIANTS[variant], className,
      )}
      {...rest}
    >
      {loading ? <Loader2 className="size-4 animate-spin" aria-hidden /> : icon}
      {children}
    </button>
  );
}

export function Spinner({ className }: { className?: string }) {
  return <Loader2 className={cx('animate-spin text-muted', className ?? 'size-6')} aria-label="Loading" />;
}

export function PageLoader() {
  return <div className="grid place-items-center py-24"><Spinner /></div>;
}

export function Field({ label, hint, error, children, className }: { label?: ReactNode; hint?: ReactNode; error?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <label className={cx('block', className)}>
      {label && <span className="label">{label}</span>}
      {children}
      {error ? <span className="mt-1 block text-[13px] text-danger">{error}</span> : hint ? <span className="hint mt-1 block">{hint}</span> : null}
    </label>
  );
}

const TONES = {
  neutral: 'bg-ink/5 text-ink-2',
  info: 'bg-info-soft text-info',
  ok: 'bg-ok-soft text-ok',
  warn: 'bg-warn-soft text-warn',
  danger: 'bg-danger-soft text-danger',
  accent: 'bg-accent-soft text-accent',
};
export type Tone = keyof typeof TONES;

export function Badge({ tone = 'neutral', children, dot }: { tone?: Tone; children: ReactNode; dot?: boolean }) {
  return (
    <span className={cx('inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-medium whitespace-nowrap', TONES[tone])}>
      {dot && <span className="size-1.5 rounded-full bg-current" aria-hidden />}
      {children}
    </span>
  );
}

export const STATUS_TONE: Record<string, Tone> = {
  pending: 'warn', sent: 'info', opened: 'accent', completed: 'ok', declined: 'danger', voided: 'neutral', expired: 'neutral',
};

export function StatusBadge({ status, kind }: { status: string; kind: 'doc' | 'signer' }) {
  const { t } = useI18n();
  return <Badge tone={STATUS_TONE[status] ?? 'neutral'} dot>{t(`status.${kind}.${status}`)}</Badge>;
}

/** Centered dialog on wide screens, bottom sheet on phones. */
export function Modal({ title, onClose, children, footer, wide }: { title?: ReactNode; onClose: () => void; children: ReactNode; footer?: ReactNode; wide?: boolean }) {
  const { t } = useI18n();
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    ref.current?.focus();
    return () => { document.removeEventListener('keydown', onKey); document.body.style.overflow = prev; };
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center sm:p-4" role="dialog" aria-modal="true">
      <div className="absolute inset-0 bg-ink/45 animate-fade" onClick={onClose} />
      <div
        ref={ref}
        tabIndex={-1}
        className={cx(
          'relative w-full bg-surface shadow-pop outline-none flex flex-col max-h-[92dvh] rounded-t-2xl sm:rounded-2xl animate-sheet sm:animate-pop',
          wide ? 'sm:max-w-2xl' : 'sm:max-w-md',
        )}
      >
        <div className="flex items-center justify-between gap-3 px-5 pt-4 pb-2">
          <h2 className="text-[17px] font-semibold">{title}</h2>
          <button onClick={onClose} className="grid size-9 place-items-center rounded-lg text-muted hover:bg-ink/5 -me-2" aria-label={t('common.close')}>
            <X className="size-5" />
          </button>
        </div>
        <div className="px-5 pb-4 overflow-y-auto">{children}</div>
        {footer && <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line px-5 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">{footer}</div>}
      </div>
    </div>
  );
}

export function LanguageSwitch({ persist = true, compact }: { persist?: boolean; compact?: boolean }) {
  const { locale, setLocale, t } = useI18n();
  return (
    <label className="relative inline-flex items-center">
      <span className="sr-only">{t('common.language')}</span>
      <Globe className="pointer-events-none absolute start-2.5 size-4 text-muted" aria-hidden />
      <select
        value={locale}
        onChange={(e) => setLocale(e.target.value as Locale, persist)}
        className={cx('appearance-none rounded-lg border border-line-strong bg-white ps-8 pe-7 text-sm font-medium text-ink-2 hover:bg-canvas', compact ? 'h-9' : 'h-10')}
      >
        {LOCALES.map((l) => <option key={l} value={l}>{LOCALE_NAMES[l]}</option>)}
      </select>
      <ChevronDown className="pointer-events-none absolute end-2 size-4 text-muted" aria-hidden />
    </label>
  );
}

// ---------- toasts ----------

interface Toast { id: number; text: string; tone: 'ok' | 'danger' }
const ToastCtx = createContext<(text: string, tone?: Toast['tone']) => void>(() => {});
export const useToast = () => useContext(ToastCtx);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const push = useCallback((text: string, tone: Toast['tone'] = 'ok') => {
    const id = Date.now() + Math.random();
    setToasts((list) => [...list, { id, text, tone }]);
    setTimeout(() => setToasts((list) => list.filter((x) => x.id !== id)), tone === 'danger' ? 6000 : 3200);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="pointer-events-none fixed inset-x-0 bottom-4 z-[60] flex flex-col items-center gap-2 px-4" aria-live="polite">
        {toasts.map((x) => (
          <div key={x.id} className={cx('pointer-events-auto flex items-center gap-2 rounded-xl px-4 py-2.5 text-sm font-medium text-white shadow-pop animate-pop max-w-md', x.tone === 'danger' ? 'bg-danger' : 'bg-ink')}>
            {x.tone === 'ok' && <Check className="size-4 shrink-0" aria-hidden />}
            {x.text}
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

export function useCopy() {
  const toast = useToast();
  const { t } = useI18n();
  return useCallback(async (text: string, message?: string) => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const el = document.createElement('textarea');
      el.value = text; el.style.position = 'fixed'; el.style.opacity = '0';
      document.body.appendChild(el); el.select(); document.execCommand('copy'); el.remove();
    }
    toast(message ?? t('common.copied'));
  }, [toast, t]);
}

export function Empty({ icon, title, text, action }: { icon?: ReactNode; title: string; text?: string; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center text-center px-6 py-14">
      {icon && <div className="mb-4 grid size-14 place-items-center rounded-2xl bg-accent-soft text-accent">{icon}</div>}
      <h3 className="text-base font-semibold">{title}</h3>
      {text && <p className="mt-1 max-w-sm text-sm text-muted">{text}</p>}
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}

export function Logo({ name }: { name?: string }) {
  return (
    <span className="inline-flex items-center gap-2 font-semibold text-ink">
      <svg viewBox="0 0 32 32" className="size-7 shrink-0" aria-hidden>
        <rect width="32" height="32" rx="8" className="fill-accent" />
        <path d="M8 20.5c3-1 4.5-9 7-9s1 9 3.500 9 3-4.500 5.500-4.500" fill="none" stroke="#fff" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      {name && <span className="truncate">{name}</span>}
    </span>
  );
}
