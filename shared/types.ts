export type Locale = 'en' | 'he' | 'ar';
export const LOCALES: Locale[] = ['en', 'he', 'ar'];
export const RTL_LOCALES: Locale[] = ['he', 'ar'];
export const LOCALE_NAMES: Record<Locale, string> = { en: 'English', he: 'עברית', ar: 'العربية' };

export type FieldType =
  | 'signature' | 'initials' | 'text' | 'date' | 'checkbox'
  | 'select' | 'image' | 'id_number' | 'name' | 'phone';

export const FIELD_TYPES: FieldType[] = [
  'signature', 'initials', 'name', 'text', 'date', 'id_number', 'phone', 'checkbox', 'select', 'image',
];

export interface Role { id: string; name: string }

/** Coordinates are fractions (0..1) of the displayed page, origin at the top-left. */
export interface Field {
  id: string;
  type: FieldType;
  role: string;
  page: number;
  x: number; y: number; w: number; h: number;
  required: boolean;
  label?: string;
  options?: string[];
}

export interface PageInfo { width: number; height: number }

export type FieldValue = string | boolean;
export type Values = Record<string, FieldValue>;

export type AuthMethod = 'none' | 'access_code' | 'email_otp';
export type SubmissionStatus = 'pending' | 'completed' | 'declined' | 'voided' | 'expired';
export type SubmitterStatus = 'pending' | 'sent' | 'opened' | 'completed' | 'declined';
export type SigningOrder = 'parallel' | 'sequential';

export interface DeviceSignature {
  alg: 'ECDSA-P256-SHA256';
  public_key: JsonWebKey;
  signature: string; // base64
  payload: string;   // exact string that was signed
}

/** Default field sizes as a fraction of page width / height. */
export const FIELD_DEFAULTS: Record<FieldType, { w: number; h: number }> = {
  signature: { w: 0.26, h: 0.06 },
  initials: { w: 0.1, h: 0.045 },
  text: { w: 0.26, h: 0.028 },
  name: { w: 0.26, h: 0.028 },
  phone: { w: 0.2, h: 0.028 },
  id_number: { w: 0.18, h: 0.028 },
  date: { w: 0.16, h: 0.028 },
  checkbox: { w: 0.028, h: 0.02 },
  select: { w: 0.22, h: 0.028 },
  image: { w: 0.22, h: 0.12 },
};
