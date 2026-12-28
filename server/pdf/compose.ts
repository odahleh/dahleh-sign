/**
 * Document preparation for requests that arrive without a visual layout: turning plain text into
 * a PDF, appending a signature page, and locating anchor text so fields can be placed next to it.
 */
import { PDFDocument, rgb } from 'pdf-lib';
import { FIELD_DEFAULTS, type Field, type FieldType, type Locale, type PageInfo } from '../../shared/types';
import { isRtl, st } from '../../shared/i18n';
import { drawLine, embedFonts, isRtlText, wrapText } from './text';

const A4 = { w: 595.28, h: 841.89 };

/** Renders plain text (with optional "# " / "## " headings and "- " bullets) as an A4 PDF. */
export async function textToPdf(text: string): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const fonts = await embedFonts(doc);
  const M = 60, W = A4.w - M * 2;
  let page = doc.addPage([A4.w, A4.h]);
  let y = A4.h - M;
  for (const raw of text.replace(/\r\n?/g, '\n').split('\n')) {
    let line = raw.trimEnd();
    let size = 11, bold = false, gapBefore = 0, indent = 0;
    if (/^#\s+/.test(line)) { line = line.replace(/^#\s+/, ''); size = 18; bold = true; gapBefore = 8; }
    else if (/^#{2,}\s+/.test(line)) { line = line.replace(/^#+\s+/, ''); size = 13.5; bold = true; gapBefore = 8; }
    else if (/^[-*•]\s+/.test(line)) { line = `•  ${line.replace(/^[-*•]\s+/, '')}`; indent = 10; }
    line = line.replace(/\*\*(.+?)\*\*/g, '$1');
    if (!line.trim()) { y -= 9; continue; }
    y -= gapBefore;
    const lh = size * 1.55;
    const dir = isRtlText(line) ? 'rtl' : 'ltr';
    for (const part of wrapText(line, fonts, { size, bold }, W - indent)) {
      if (y - lh < M) { page = doc.addPage([A4.w, A4.h]); y = A4.h - M; }
      y -= lh;
      drawLine(page, part, fonts, { x: dir === 'rtl' ? M : M + indent, y: y + lh * 0.3, size, bold, width: W - indent, dir, color: rgb(0.08, 0.09, 0.12) });
    }
    if (bold) y -= 4;
  }
  return doc.save();
}

/** Appends a page with a signature line and date for every signer; returns the matching fields. */
export async function appendSignaturePage(
  pdf: Uint8Array, signers: { role: string; name: string }[], locale: Locale, pageCount: number,
): Promise<{ bytes: Uint8Array; fields: Field[]; pages: PageInfo[] }> {
  const doc = await PDFDocument.load(pdf);
  const fonts = await embedFonts(doc);
  const rtl = isRtl(locale);
  const dir = rtl ? 'rtl' : 'ltr';
  const M = 60, W = A4.w - M * 2;
  const fields: Field[] = [];
  const pages: PageInfo[] = [];
  const BLOCK = 118, SIG_W = 220, DATE_W = 120, GAP = 40;
  let page = doc.addPage([A4.w, A4.h]);
  pages.push({ width: A4.w, height: A4.h });
  let pageIndex = pageCount;
  let y = A4.h - M - 10;
  drawLine(page, st(locale, 'sigpage.title'), fonts, { x: M, y, size: 18, bold: true, width: W, dir, align: 'start' });
  y -= 26;
  for (const line of wrapText(st(locale, 'sigpage.intro'), fonts, { size: 10.5 }, W)) {
    drawLine(page, line, fonts, { x: M, y, size: 10.5, width: W, dir, align: 'start', color: rgb(0.3, 0.33, 0.38) });
    y -= 16;
  }
  y -= 14;
  signers.forEach((signer, i) => {
    if (y - BLOCK < M) {
      page = doc.addPage([A4.w, A4.h]);
      pages.push({ width: A4.w, height: A4.h });
      pageIndex++;
      y = A4.h - M - 10;
    }
    drawLine(page, signer.name || signer.role, fonts, { x: M, y, size: 12, bold: true, width: W, dir: 'auto', align: rtl ? 'right' : 'left' });
    const lineY = y - 78;
    const sigX = rtl ? A4.w - M - SIG_W : M;
    const dateX = rtl ? sigX - GAP - DATE_W : M + SIG_W + GAP;
    for (const [x, w, key] of [[sigX, SIG_W, 'sigpage.signature'], [dateX, DATE_W, 'sigpage.date']] as const) {
      page.drawLine({ start: { x, y: lineY }, end: { x: x + w, y: lineY }, thickness: 0.8, color: rgb(0.35, 0.38, 0.43) });
      drawLine(page, st(locale, key), fonts, { x, y: lineY - 14, size: 9, width: w, dir, align: 'start', color: rgb(0.42, 0.45, 0.52) });
    }
    const frac = (x: number, top: number, w: number, h: number) => ({ x: x / A4.w, y: (A4.h - top) / A4.h, w: w / A4.w, h: h / A4.h });
    fields.push({ id: `sig${i + 1}`, type: 'signature', role: signer.role, page: pageIndex, required: true, ...frac(sigX, lineY + 56, SIG_W, 54) });
    fields.push({ id: `date${i + 1}`, type: 'date', role: signer.role, page: pageIndex, required: true, ...frac(dateX, lineY + 24, DATE_W, 22) });
    y -= BLOCK;
  });
  return { bytes: await doc.save(), fields, pages };
}

export interface AnchorHit { page: number; x: number; y: number; w: number; h: number }

/**
 * Finds every occurrence of each anchor string. Positions are page fractions with a top-left origin.
 * Matching is case-insensitive and tolerant of the way PDFs split a line into several text items.
 */
export async function findAnchors(pdf: Uint8Array, anchors: string[]): Promise<Map<string, AnchorHit[]>> {
  const pdfjs: any = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = pdfjs.getDocument({ data: new Uint8Array(pdf), useSystemFonts: true, isEvalSupported: false, verbosity: 0 });
  const doc = await task.promise;
  const hits = new Map<string, AnchorHit[]>(anchors.map((a) => [a, []]));
  try {
    for (let p = 1; p <= doc.numPages; p++) {
      const page = await doc.getPage(p);
      const vp = page.getViewport({ scale: 1 });
      const content = await page.getTextContent();
      // Group text items into lines by baseline.
      const lines = new Map<number, { x: number; top: number; w: number; h: number; str: string }[]>();
      for (const it of content.items as any[]) {
        if (!it.str) continue;
        const [vx, vy] = vp.convertToViewportPoint(it.transform[4], it.transform[5]);
        const h = it.height || Math.abs(it.transform[3]) || 10;
        const key = Math.round(vy / 3);
        if (!lines.has(key)) lines.set(key, []);
        lines.get(key)!.push({ x: vx, top: vy - h, w: it.width, h, str: it.str });
      }
      for (const items of lines.values()) {
        items.sort((a, b) => a.x - b.x);
        // Character offsets of each item within the joined line, to map a match back to x positions.
        let text = '';
        const spans = items.map((it) => { const start = text.length; text += it.str; return { it, start, end: text.length }; });
        const lower = text.toLowerCase();
        const xAt = (idx: number) => {
          const span = spans.find((s) => idx >= s.start && idx <= s.end) ?? spans[spans.length - 1];
          const len = span.end - span.start || 1;
          return span.it.x + (span.it.w * (idx - span.start)) / len;
        };
        for (const anchor of anchors) {
          const needle = anchor.toLowerCase();
          for (let from = 0; ; ) {
            const idx = lower.indexOf(needle, from);
            if (idx < 0) break;
            const x1 = xAt(idx), x2 = xAt(idx + needle.length);
            const ref = spans.find((s) => idx >= s.start && idx < s.end)?.it ?? items[0];
            hits.get(anchor)!.push({
              page: p - 1, x: Math.min(x1, x2) / vp.width, y: ref.top / vp.height,
              w: Math.abs(x2 - x1) / vp.width, h: ref.h / vp.height,
            });
            from = idx + needle.length;
          }
        }
      }
      page.cleanup();
    }
  } finally {
    await task.destroy();
  }
  return hits;
}

export type Placement = 'right' | 'left' | 'below' | 'above' | 'over';

/** The box for a field placed relative to an anchor, clamped to the page. */
export function placeAtAnchor(hit: AnchorHit, type: FieldType, placement: Placement, size: { w?: number; h?: number }, offset: { x: number; y: number }) {
  const w = size.w ?? FIELD_DEFAULTS[type].w;
  const h = size.h ?? FIELD_DEFAULTS[type].h;
  const gap = 0.012;
  let x = hit.x, y = hit.y;
  if (placement === 'right') { x = hit.x + hit.w + gap; y = hit.y + hit.h - h; }
  else if (placement === 'left') { x = hit.x - gap - w; y = hit.y + hit.h - h; }
  else if (placement === 'below') { y = hit.y + hit.h + gap * 0.6; }
  else if (placement === 'above') { y = hit.y - gap * 0.6 - h; }
  else { y = hit.y + hit.h / 2 - h / 2; }
  x += offset.x; y += offset.y;
  const cw = Math.min(w, 1), ch = Math.min(h, 1);
  return { x: Math.min(Math.max(0, x), 1 - cw), y: Math.min(Math.max(0, y), 1 - ch), w: cw, h: ch };
}
