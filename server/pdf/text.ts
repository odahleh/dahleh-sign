/**
 * Bidirectional text drawing for pdf-lib.
 *
 * pdf-lib has no notion of text direction or font fallback. fontkit (which pdf-lib uses for
 * custom fonts) shapes Arabic and lays out a single-script right-to-left string correctly, so
 * the job here is to split a string into runs of one direction and one font, order those runs
 * visually (Unicode Bidi Algorithm, via bidi-js) and draw them one after another.
 */
import fs from 'node:fs';
import path from 'node:path';
import bidiFactory from 'bidi-js';
import fontkit from '@pdf-lib/fontkit';
import { PDFDocument, PDFFont, PDFPage, rgb, type RGB } from 'pdf-lib';
import { ROOT } from '../config';

const bidi = bidiFactory();

type Script = 'latin' | 'hebrew' | 'arabic';
type Weight = 'regular' | 'bold';

const FILES: Record<Script, Record<Weight, string>> = {
  latin: { regular: 'NotoSans-Regular.ttf', bold: 'NotoSans-Bold.ttf' },
  hebrew: { regular: 'NotoSansHebrew-Regular.ttf', bold: 'NotoSansHebrew-Bold.ttf' },
  arabic: { regular: 'IBMPlexSansArabic-Regular.ttf', bold: 'IBMPlexSansArabic-Bold.ttf' },
};

interface LoadedFont { bytes: Buffer; fk: any }
const cache = new Map<string, LoadedFont>();

function loadFont(script: Script, weight: Weight): LoadedFont {
  const file = FILES[script][weight];
  let f = cache.get(file);
  if (!f) {
    const bytes = fs.readFileSync(path.join(ROOT, 'assets', 'fonts', file));
    f = { bytes, fk: (fontkit as any).create(bytes) };
    cache.set(file, f);
  }
  return f;
}

export interface Fonts {
  pdf: Record<Weight, Record<Script, PDFFont>>;
  fk: Record<Weight, Record<Script, any>>;
}

export async function embedFonts(doc: PDFDocument): Promise<Fonts> {
  doc.registerFontkit(fontkit as any);
  const fonts: Fonts = { pdf: { regular: {}, bold: {} } as any, fk: { regular: {}, bold: {} } as any };
  for (const weight of ['regular', 'bold'] as Weight[]) {
    for (const script of ['latin', 'hebrew', 'arabic'] as Script[]) {
      const f = loadFont(script, weight);
      fonts.pdf[weight][script] = await doc.embedFont(f.bytes, { subset: true });
      fonts.fk[weight][script] = f.fk;
    }
  }
  return fonts;
}

function scriptOf(cp: number): Script | null {
  if ((cp >= 0x0590 && cp <= 0x05ff) || (cp >= 0xfb1d && cp <= 0xfb4f)) return 'hebrew';
  if ((cp >= 0x0600 && cp <= 0x06ff) || (cp >= 0x0750 && cp <= 0x077f) || (cp >= 0x08a0 && cp <= 0x08ff) ||
      (cp >= 0xfb50 && cp <= 0xfdff) || (cp >= 0xfe70 && cp <= 0xfeff)) return 'arabic';
  return null;
}

interface Run { text: string; level: number; script: Script }

/** Replaces characters none of our fonts can draw, and control characters, so nothing renders as tofu. */
function sanitize(text: string, fonts: Fonts, weight: Weight): string {
  let out = '';
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    if (cp === 0x09) { out += '    '; continue; }
    // Combining marks (tashkeel, niqqud) need GPOS positioning that pdf-lib does not apply; drop them.
    if ((cp >= 0x064b && cp <= 0x065f) || cp === 0x0670 || (cp >= 0x06d6 && cp <= 0x06ed) ||
        (cp >= 0x0591 && cp <= 0x05bd) || cp === 0x05bf || cp === 0x05c1 || cp === 0x05c2 || cp === 0x05c4 || cp === 0x05c5 || cp === 0x05c7) continue;
    if (cp < 0x20 || (cp >= 0x200b && cp <= 0x200f) || (cp >= 0x202a && cp <= 0x202e) || (cp >= 0x2066 && cp <= 0x2069) || cp === 0xfeff) continue;
    const s = scriptOf(cp) ?? 'latin';
    if (fonts.fk[weight][s].hasGlyphForCodePoint(cp) || fonts.fk[weight].latin.hasGlyphForCodePoint(cp)) out += ch;
    else out += '?';
  }
  return out;
}

export type Direction = 'ltr' | 'rtl' | 'auto';

function toRuns(text: string, fonts: Fonts, weight: Weight, dir: Direction): { runs: Run[]; rtl: boolean } {
  const emb = bidi.getEmbeddingLevels(text, dir === 'auto' ? undefined : dir);
  const baseLevel = emb.paragraphs[0]?.level ?? 0;
  const runs: Run[] = [];
  let cur: Run | null = null;
  for (let i = 0; i < text.length; ) {
    const cp = text.codePointAt(i)!;
    const ch = String.fromCodePoint(cp);
    const level = emb.levels[i];
    let script: Script = scriptOf(cp) ?? 'latin';
    if (script !== 'latin' && !fonts.fk[weight][script].hasGlyphForCodePoint(cp)) script = 'latin';
    // Keep spaces inside the surrounding run instead of fragmenting it.
    if ((cp === 0x20 || cp === 0xa0) && cur && cur.level === level) script = cur.script;
    if (cur && cur.level === level && cur.script === script) cur.text += ch;
    else { cur = { text: ch, level, script }; runs.push(cur); }
    i += ch.length;
  }
  // Rule L2: from the highest level down to the lowest odd level, reverse runs at or above it.
  let max = 0, minOdd = 99;
  for (const r of runs) { max = Math.max(max, r.level); if (r.level % 2 === 1) minOdd = Math.min(minOdd, r.level); }
  for (let lvl = max; lvl >= minOdd; lvl--) {
    let i = 0;
    while (i < runs.length) {
      if (runs[i].level >= lvl) {
        let k = i;
        while (k + 1 < runs.length && runs[k + 1].level >= lvl) k++;
        for (let a = i, b = k; a < b; a++, b--) [runs[a], runs[b]] = [runs[b], runs[a]];
        i = k + 1;
      } else i++;
    }
  }
  return { runs, rtl: baseLevel % 2 === 1 };
}

/** The string to hand to pdf-lib so that the glyphs of this run come out in visual order. */
function visualString(run: Run, fonts: Fonts, weight: Weight): string {
  let text = run.text;
  const wantRtl = run.level % 2 === 1;
  if (wantRtl) {
    text = Array.from(text).map((c) => bidi.getMirroredCharacter(c) ?? c).join('');
  }
  const fkRtl = fonts.fk[weight][run.script].layout(text).direction === 'rtl';
  if (wantRtl !== fkRtl) text = Array.from(text).reverse().join('');
  return text;
}

export interface TextStyle {
  size: number;
  bold?: boolean;
  color?: RGB;
  dir?: Direction;
}

export function measureText(text: string, fonts: Fonts, style: TextStyle): number {
  const weight: Weight = style.bold ? 'bold' : 'regular';
  const clean = sanitize(text, fonts, weight);
  if (!clean) return 0;
  let w = 0;
  for (const run of toRuns(clean, fonts, weight, style.dir ?? 'auto').runs) {
    w += fonts.pdf[weight][run.script].widthOfTextAtSize(visualString(run, fonts, weight), style.size);
  }
  return w;
}

export function isRtlText(text: string, dir: Direction = 'auto'): boolean {
  if (dir !== 'auto') return dir === 'rtl';
  return (bidi.getEmbeddingLevels(text).paragraphs[0]?.level ?? 0) % 2 === 1;
}

export type Align = 'left' | 'right' | 'center' | 'start' | 'end';

export interface DrawOptions extends TextStyle {
  /** Left edge of the available box. */
  x: number;
  /** Baseline of the (first) line. */
  y: number;
  /** Width of the available box; needed for right / center alignment and wrapping. */
  width?: number;
  align?: Align;
}

/** Draws one line of text. Returns the width drawn. */
export function drawLine(page: PDFPage, text: string, fonts: Fonts, o: DrawOptions): number {
  const weight: Weight = o.bold ? 'bold' : 'regular';
  const clean = sanitize(text, fonts, weight);
  if (!clean) return 0;
  const { runs, rtl } = toRuns(clean, fonts, weight, o.dir ?? 'auto');
  const parts = runs.map((run) => {
    const str = visualString(run, fonts, weight);
    const font = fonts.pdf[weight][run.script];
    return { str, font, w: font.widthOfTextAtSize(str, o.size) };
  });
  const total = parts.reduce((s, p) => s + p.w, 0);
  let align = o.align ?? 'start';
  if (align === 'start') align = rtl ? 'right' : 'left';
  if (align === 'end') align = rtl ? 'left' : 'right';
  let x = o.x;
  if (o.width !== undefined) {
    if (align === 'right') x = o.x + o.width - total;
    else if (align === 'center') x = o.x + (o.width - total) / 2;
  }
  for (const p of parts) {
    page.drawText(p.str, { x, y: o.y, size: o.size, font: p.font, color: o.color ?? rgb(0, 0, 0) });
    x += p.w;
  }
  return total;
}

/** Greedy word wrap on the logical string. */
export function wrapText(text: string, fonts: Fonts, style: TextStyle, maxWidth: number): string[] {
  const lines: string[] = [];
  for (const para of text.split(/\r?\n/)) {
    const words = para.split(/ +/).filter(Boolean);
    let line = '';
    for (const word of words) {
      const candidate = line ? `${line} ${word}` : word;
      if (measureText(candidate, fonts, style) <= maxWidth) { line = candidate; continue; }
      if (line) lines.push(line);
      // A single word wider than the box is broken by characters.
      let rest = word;
      while (measureText(rest, fonts, style) > maxWidth && rest.length > 1) {
        let n = rest.length - 1;
        while (n > 1 && measureText(rest.slice(0, n), fonts, style) > maxWidth) n--;
        lines.push(rest.slice(0, n));
        rest = rest.slice(n);
      }
      line = rest;
    }
    lines.push(line);
  }
  return lines;
}

/** Draws wrapped text top-down starting at baseline y. Returns the baseline after the last line. */
export function drawParagraph(page: PDFPage, text: string, fonts: Fonts, o: DrawOptions & { width: number; lineHeight?: number }): number {
  const lh = o.lineHeight ?? o.size * 1.45;
  let y = o.y;
  for (const para of text.split(/\r?\n/)) {
    // Direction is decided once per paragraph so all of its wrapped lines align the same way.
    const dir: Direction = o.dir && o.dir !== 'auto' ? o.dir : isRtlText(para) ? 'rtl' : 'ltr';
    for (const line of wrapText(para, fonts, o, o.width)) {
      drawLine(page, line, fonts, { ...o, y, dir });
      y -= lh;
    }
  }
  return y;
}
