import type { Field, Values } from './types';

/** Validates a 9-digit identity number including its check digit. */
export function isValidIdNumber(input: string): boolean {
  const id = String(input ?? '').trim();
  if (!/^\d{5,9}$/.test(id)) return false;
  const digits = id.padStart(9, '0');
  let sum = 0;
  for (let i = 0; i < 9; i++) {
    let n = Number(digits[i]) * ((i % 2) + 1);
    if (n > 9) n -= 9;
    sum += n;
  }
  return sum % 10 === 0;
}

/**
 * Normalises a phone number to international digits without "+", as wa.me expects.
 * Local numbers (leading 0) get the default country code; returns '' when unusable.
 */
export function normalizePhone(input: string | null | undefined, defaultCountryCode = '972'): string {
  if (!input) return '';
  let s = String(input).trim();
  const plus = s.startsWith('+');
  s = s.replace(/\D/g, '');
  if (!s) return '';
  if (plus) return s;
  if (s.startsWith('00')) return s.slice(2);
  if (s.startsWith('0')) return defaultCountryCode + s.slice(1);
  if (s.length <= 9) return defaultCountryCode + s;
  return s;
}

export function isValidEmail(s: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(s);
}

export function isEmptyValue(v: unknown): boolean {
  return v === undefined || v === null || v === '' || v === false;
}

/** Returns an i18n error key when the value is not acceptable for the field, else null. */
export function validateFieldValue(field: Field, value: unknown): string | null {
  if (isEmptyValue(value)) return field.required ? 'err.required' : null;
  switch (field.type) {
    case 'checkbox':
      return typeof value === 'boolean' ? null : 'err.invalid';
    case 'signature': case 'initials': case 'image':
      return typeof value === 'string' && /^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(value) ? null : 'err.invalid';
    case 'date':
      return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value)) ? null : 'err.date';
    case 'id_number':
      return typeof value === 'string' && isValidIdNumber(value) ? null : 'err.id_number';
    case 'phone':
      return typeof value === 'string' && value.replace(/\D/g, '').length >= 7 && value.length <= 24 ? null : 'err.phone';
    case 'select':
      return typeof value === 'string' && (field.options ?? []).includes(value) ? null : 'err.invalid';
    default:
      return typeof value === 'string' && value.length <= 2000 ? null : 'err.invalid';
  }
}

/** Stable serialisation of a signer's values; both browser and server hash exactly this string. */
export function canonicalValues(values: Values): string {
  const keys = Object.keys(values).filter((k) => !isEmptyValue(values[k])).sort();
  return JSON.stringify(keys.map((k) => [k, values[k]]));
}

export function formatDateValue(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : iso;
}

export function interpolate(tpl: string, vars: Record<string, string | number>): string {
  return tpl.replace(/\{(\w+)\}/g, (_, k) => (k in vars ? String(vars[k]) : `{${k}}`));
}
