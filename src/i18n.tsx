import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { serverDicts } from '../shared/i18n';
import { LOCALES, RTL_LOCALES, type Locale } from '../shared/types';
import { interpolate } from '../shared/util';
import en from './locales/en';
import he from './locales/he';
import ar from './locales/ar';

const dicts: Record<Locale, Record<string, string>> = {
  en: { ...serverDicts.en, ...en },
  he: { ...serverDicts.he, ...he },
  ar: { ...serverDicts.ar, ...ar },
};

export type TFn = (key: string, vars?: Record<string, string | number>) => string;

interface I18n {
  locale: Locale;
  dir: 'ltr' | 'rtl';
  t: TFn;
  /** `persist` remembers the choice for the dashboard; signing pages pass false. */
  setLocale(locale: Locale, persist?: boolean): void;
  formatDate(d: string | Date | null | undefined, withTime?: boolean): string;
}

const Ctx = createContext<I18n>(null as any);
const STORAGE_KEY = 'dahleh-sign.locale';
const INTL: Record<Locale, string> = { en: 'en-GB', he: 'he-IL', ar: 'ar-IL-u-nu-latn' };

export function translate(locale: Locale, key: string, vars: Record<string, string | number> = {}): string {
  return interpolate(dicts[locale][key] ?? dicts.en[key] ?? key, vars);
}

function initialLocale(): Locale {
  const stored = localStorage.getItem(STORAGE_KEY) as Locale | null;
  if (stored && LOCALES.includes(stored)) return stored;
  const nav = navigator.language.slice(0, 2);
  return nav === 'he' || nav === 'iw' ? 'he' : nav === 'ar' ? 'ar' : 'en';
}

export function I18nProvider({ children }: { children: ReactNode }) {
  const [locale, setLocaleState] = useState<Locale>(initialLocale);
  const dir = RTL_LOCALES.includes(locale) ? 'rtl' : 'ltr';

  useEffect(() => {
    document.documentElement.lang = locale;
    document.documentElement.dir = dir;
  }, [locale, dir]);

  const setLocale = useCallback((next: Locale, persist = true) => {
    if (persist) localStorage.setItem(STORAGE_KEY, next);
    setLocaleState(next);
  }, []);

  const value = useMemo<I18n>(() => ({
    locale,
    dir,
    setLocale,
    t: (key, vars) => translate(locale, key, vars),
    formatDate(d, withTime = true) {
      if (!d) return '';
      const date = typeof d === 'string' ? new Date(d) : d;
      return new Intl.DateTimeFormat(INTL[locale], withTime
        ? { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }
        : { day: 'numeric', month: 'short', year: 'numeric' }).format(date);
    },
  }), [locale, dir, setLocale]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export const useI18n = () => useContext(Ctx);
