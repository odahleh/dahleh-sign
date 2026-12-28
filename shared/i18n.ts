import en from './locales/en';
import he from './locales/he';
import ar from './locales/ar';
import { RTL_LOCALES, type Locale } from './types';
import { interpolate } from './util';

export type ServerKey = keyof typeof en;
const dicts: Record<Locale, Record<string, string>> = { en, he, ar };

export function st(locale: Locale, key: ServerKey, vars: Record<string, string | number> = {}): string {
  return interpolate(dicts[locale]?.[key] ?? en[key] ?? key, vars);
}

export const isRtl = (locale: Locale) => RTL_LOCALES.includes(locale);
export const dirOf = (locale: Locale): 'rtl' | 'ltr' => (isRtl(locale) ? 'rtl' : 'ltr');
export const serverDicts = dicts;
