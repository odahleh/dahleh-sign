import { useEffect, useRef, useState } from 'react';
import SignaturePad from 'signature_pad';
import { Eraser, ImageUp, Keyboard, PenLine } from 'lucide-react';
import { useI18n } from '../i18n';
import { Button, Modal, cx } from './ui';

const INK = '#14213d';
const TYPE_FONT = '600 96px "Caveat", "Amatic SC", "Aref Ruqaa", cursive';

/** Crops transparent margins and caps the size, so the signature fills its field. */
function trimmed(source: HTMLCanvasElement, maxWidth = 640): string | null {
  const ctx = source.getContext('2d')!;
  const { width, height } = source;
  const data = ctx.getImageData(0, 0, width, height).data;
  let top = height, left = width, right = -1, bottom = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] > 12) {
        if (x < left) left = x;
        if (x > right) right = x;
        if (y < top) top = y;
        if (y > bottom) bottom = y;
      }
    }
  }
  if (right < 0) return null;
  const pad = 8;
  left = Math.max(0, left - pad); top = Math.max(0, top - pad);
  right = Math.min(width - 1, right + pad); bottom = Math.min(height - 1, bottom + pad);
  const w = right - left + 1, h = bottom - top + 1;
  const scale = Math.min(1, maxWidth / w);
  const out = document.createElement('canvas');
  out.width = Math.max(1, Math.round(w * scale));
  out.height = Math.max(1, Math.round(h * scale));
  const octx = out.getContext('2d')!;
  octx.imageSmoothingQuality = 'high';
  octx.drawImage(source, left, top, w, h, 0, 0, out.width, out.height);
  return out.toDataURL('image/png');
}

function renderTyped(text: string): string | null {
  const canvas = document.createElement('canvas');
  canvas.width = 1200; canvas.height = 300;
  const ctx = canvas.getContext('2d')!;
  ctx.font = TYPE_FONT;
  const measured = ctx.measureText(text).width;
  if (measured > 1120) ctx.font = TYPE_FONT.replace('96px', `${Math.floor((96 * 1120) / measured)}px`);
  ctx.fillStyle = INK;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 600, 150);
  return trimmed(canvas);
}

/** Loads a photo of a signature and turns the paper background transparent. */
async function fromImage(file: File): Promise<string | null> {
  const img = new Image();
  const url = URL.createObjectURL(file);
  try {
    await new Promise<void>((resolve, reject) => { img.onload = () => resolve(); img.onerror = () => reject(new Error('image')); img.src = url; });
  } finally {
    URL.revokeObjectURL(url);
  }
  const scale = Math.min(1, 1000 / Math.max(img.width, img.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(img.width * scale); canvas.height = Math.round(img.height * scale);
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const d = image.data;
  for (let i = 0; i < d.length; i += 4) {
    const lum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    const alpha = Math.max(0, Math.min(255, (205 - lum) * 3));
    d[i + 3] = Math.min(d[i + 3], alpha);
  }
  ctx.putImageData(image, 0, 0);
  return trimmed(canvas);
}

type Tab = 'draw' | 'type' | 'upload';

export function SignatureModal({ kind, name, onDone, onClose }: { kind: 'signature' | 'initials'; name: string; onDone: (dataUrl: string) => void; onClose: () => void }) {
  const { t } = useI18n();
  const [tab, setTab] = useState<Tab>('draw');
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const padRef = useRef<SignaturePad | null>(null);
  const [hasInk, setHasInk] = useState(false);
  const initials = name.split(/\s+/).filter(Boolean).map((p) => p[0]).join('').slice(0, 4);
  const [typed, setTyped] = useState(kind === 'initials' ? initials : name);
  const [uploaded, setUploaded] = useState<string | null>(null);
  const [uploadError, setUploadError] = useState(false);

  useEffect(() => {
    if (tab !== 'draw') return;
    const canvas = canvasRef.current!;
    const ratio = Math.max(window.devicePixelRatio || 1, 1);
    canvas.width = canvas.offsetWidth * ratio;
    canvas.height = canvas.offsetHeight * ratio;
    canvas.getContext('2d')!.scale(ratio, ratio);
    const pad = new SignaturePad(canvas, { penColor: INK, minWidth: 0.9, maxWidth: 2.8 });
    pad.addEventListener('endStroke', () => setHasInk(!pad.isEmpty()));
    padRef.current = pad;
    setHasInk(false);
    return () => { pad.off(); padRef.current = null; };
  }, [tab]);

  useEffect(() => { void document.fonts?.load(TYPE_FONT, typed || 'a'); }, [typed]);

  const ready = tab === 'draw' ? hasInk : tab === 'type' ? typed.trim().length > 0 : !!uploaded;

  async function done() {
    let out: string | null = null;
    if (tab === 'draw') out = trimmed(canvasRef.current!);
    else if (tab === 'type') { await document.fonts?.load(TYPE_FONT, typed); out = renderTyped(typed.trim()); }
    else out = uploaded;
    if (out) onDone(out);
  }

  const tabs: [Tab, string, typeof PenLine][] = [['draw', t('sig.draw'), PenLine], ['type', t('sig.type'), Keyboard], ['upload', t('sig.upload'), ImageUp]];

  return (
    <Modal
      wide
      title={kind === 'initials' ? t('sig.title_initials') : t('sig.title')}
      onClose={onClose}
      footer={<>
        <Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button>
        <Button variant="primary" disabled={!ready} onClick={done} data-testid="sig-done">{t('sig.use')}</Button>
      </>}
    >
      <div className="mb-3 grid grid-cols-3 gap-1 rounded-xl bg-canvas p-1" role="tablist">
        {tabs.map(([id, label, Icon]) => (
          <button key={id} role="tab" aria-selected={tab === id} onClick={() => setTab(id)}
            className={cx('flex h-9 items-center justify-center gap-1.5 rounded-lg text-sm font-medium transition-colors', tab === id ? 'bg-white text-ink shadow-card' : 'text-muted hover:text-ink')}>
            <Icon className="size-4" aria-hidden />{label}
          </button>
        ))}
      </div>

      {tab === 'draw' && (
        <div>
          <div className="relative rounded-xl border border-dashed border-line-strong bg-white">
            <canvas ref={canvasRef} data-testid="sig-canvas" className="block h-48 w-full touch-none rounded-xl" />
            <div className="pointer-events-none absolute inset-x-6 bottom-9 border-b border-line-strong" />
            {!hasInk && <p className="pointer-events-none absolute inset-x-0 bottom-2.5 text-center text-xs text-muted">{t('sig.draw_hint')}</p>}
          </div>
          <div className="mt-2 flex justify-end">
            <Button size="sm" variant="ghost" icon={<Eraser className="size-4" />} onClick={() => { padRef.current?.clear(); setHasInk(false); }}>{t('sig.clear')}</Button>
          </div>
        </div>
      )}

      {tab === 'type' && (
        <div>
          <input autoFocus className="field-input" value={typed} maxLength={60} onChange={(e) => setTyped(e.target.value)} placeholder={t('sig.type_placeholder')} dir="auto" />
          <div className="mt-3 grid h-36 place-items-center overflow-hidden rounded-xl border border-line bg-white px-4">
            <span dir="auto" className="max-w-full truncate text-ink" style={{ font: TYPE_FONT.replace('96px', '56px'), color: INK }}>{typed || ' '}</span>
          </div>
        </div>
      )}

      {tab === 'upload' && (
        <div>
          <label className="flex h-44 cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-line-strong bg-white text-center hover:bg-canvas">
            {uploaded
              ? <img src={uploaded} alt="" className="max-h-36 max-w-[90%] object-contain" />
              : <><ImageUp className="size-6 text-muted" aria-hidden /><span className="text-sm text-ink-2">{t('sig.upload_hint')}</span></>}
            <input type="file" accept="image/*" className="sr-only" onChange={async (e) => {
              const file = e.target.files?.[0];
              if (!file) return;
              try { setUploaded(await fromImage(file)); setUploadError(false); } catch { setUploadError(true); }
            }} />
          </label>
          {uploadError && <p className="mt-2 text-sm text-danger">{t('sig.upload_error')}</p>}
        </div>
      )}
      <p className="hint mt-3">{t('sig.legal_hint')}</p>
    </Modal>
  );
}
