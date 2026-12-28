import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import * as pdfjs from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type { PageInfo } from '../../shared/types';
import { cx } from './ui';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

export type PdfDoc = pdfjs.PDFDocumentProxy;

/** Loads a PDF from bytes. Returns null until ready; `failed` when the file cannot be opened. */
export function usePdf(data: ArrayBuffer | null): { pdf: PdfDoc | null; failed: boolean } {
  const [state, setState] = useState<{ pdf: PdfDoc | null; failed: boolean }>({ pdf: null, failed: false });
  useEffect(() => {
    if (!data) return;
    let cancelled = false;
    const task = pdfjs.getDocument({
      data: new Uint8Array(data.slice(0)), // pdf.js takes ownership of the buffer it is given
      cMapUrl: '/pdfjs/cmaps/', cMapPacked: true,
      standardFontDataUrl: '/pdfjs/standard_fonts/', wasmUrl: '/pdfjs/wasm/', iccUrl: '/pdfjs/iccs/',
    });
    task.promise.then(
      (pdf) => { if (cancelled) void pdf.loadingTask.destroy(); else setState({ pdf, failed: false }); },
      () => { if (!cancelled) setState({ pdf: null, failed: true }); },
    );
    return () => { cancelled = true; void task.destroy(); };
  }, [data]);
  return state;
}

interface PageProps {
  pdf: PdfDoc | null;
  index: number;
  info: PageInfo;
  children?: ReactNode;
  className?: string;
  style?: CSSProperties;
  onPointerDown?: (e: React.PointerEvent<HTMLDivElement>) => void;
  pageRef?: (el: HTMLDivElement | null) => void;
}

/**
 * One page, rendered lazily when it scrolls near the viewport. Children are laid over the page in a
 * left-to-right box so percentage positions mean the same thing in every interface language.
 */
export function PdfPage({ pdf, index, info, children, className, style, onPointerDown, pageRef }: PageProps) {
  const wrap = useRef<HTMLDivElement | null>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [near, setNear] = useState(false);
  const [width, setWidth] = useState(0);

  useEffect(() => {
    const el = wrap.current!;
    const io = new IntersectionObserver((entries) => { if (entries.some((e) => e.isIntersecting)) setNear(true); }, { rootMargin: '800px 0px' });
    io.observe(el);
    let timer = 0;
    const ro = new ResizeObserver(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setWidth((w) => (Math.abs(el.clientWidth - w) > 4 ? el.clientWidth : w)), 120);
    });
    ro.observe(el);
    setWidth(el.clientWidth);
    return () => { io.disconnect(); ro.disconnect(); window.clearTimeout(timer); };
  }, []);

  useEffect(() => {
    if (!pdf || !near || !width) return;
    let cancelled = false;
    let task: pdfjs.RenderTask | null = null;
    void pdf.getPage(index + 1).then((page) => {
      if (cancelled || !canvas.current) return;
      const base = page.getViewport({ scale: 1 });
      const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
      const viewport = page.getViewport({ scale: (width * dpr) / base.width });
      // Draw off-screen first so a re-render never shows a blank page.
      const buffer = document.createElement('canvas');
      buffer.width = Math.floor(viewport.width);
      buffer.height = Math.floor(viewport.height);
      task = page.render({ canvas: buffer, canvasContext: buffer.getContext('2d')!, viewport });
      task.promise.then(() => {
        if (cancelled || !canvas.current) return;
        canvas.current.width = buffer.width;
        canvas.current.height = buffer.height;
        canvas.current.getContext('2d')!.drawImage(buffer, 0, 0);
      }, () => {});
    });
    return () => { cancelled = true; task?.cancel(); };
  }, [pdf, index, near, width]);

  return (
    <div
      ref={(el) => { wrap.current = el; pageRef?.(el); }}
      dir="ltr"
      data-page={index}
      onPointerDown={onPointerDown}
      className={cx('relative w-full bg-white shadow-card ring-1 ring-line overflow-hidden', className)}
      style={{ aspectRatio: `${info.width} / ${info.height}`, ...style }}
    >
      <canvas ref={canvas} className="absolute inset-0 size-full" />
      {children}
    </div>
  );
}
