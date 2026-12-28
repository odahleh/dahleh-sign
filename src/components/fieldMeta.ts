import { Calendar, IdCard, Image, List, PenLine, Phone, SquareCheck, TextCursorInput, Type, User, type LucideIcon } from 'lucide-react';
import type { FieldType } from '../../shared/types';

export const FIELD_ICONS: Record<FieldType, LucideIcon> = {
  signature: PenLine, initials: Type, name: User, text: TextCursorInput, date: Calendar,
  id_number: IdCard, phone: Phone, checkbox: SquareCheck, select: List, image: Image,
};

/** One colour per signer, so it is obvious at a glance who fills in what. */
export const ROLE_COLORS = [
  { solid: '#0f5c56', soft: 'rgb(15 92 86 / 0.14)' },
  { solid: '#b4540a', soft: 'rgb(180 84 10 / 0.14)' },
  { solid: '#3b4cc0', soft: 'rgb(59 76 192 / 0.14)' },
  { solid: '#a3246b', soft: 'rgb(163 36 107 / 0.14)' },
  { solid: '#4d7c0f', soft: 'rgb(77 124 15 / 0.16)' },
  { solid: '#57534e', soft: 'rgb(87 83 78 / 0.14)' },
];
export const roleColor = (index: number) => ROLE_COLORS[(index < 0 ? 0 : index) % ROLE_COLORS.length];
