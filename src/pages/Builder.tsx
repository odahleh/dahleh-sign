import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, Check, CloudOff, Copy, Link2, Loader2, MousePointerClick, Plus, Send, Trash2, X } from 'lucide-react';
import { FIELD_DEFAULTS, FIELD_TYPES, type Field, type FieldType, type PageInfo, type Role } from '../../shared/types';
import { api, errorText } from '../api';
import { useI18n } from '../i18n';
import { PdfPage, usePdf } from '../components/PdfView';
import { FIELD_ICONS, roleColor } from '../components/fieldMeta';
import { Button, Field as FormField, Modal, PageLoader, cx, useCopy, useToast } from '../components/ui';

interface Template { id: string; name: string; pages: PageInfo[]; roles: Role[]; fields: Field[]; share_enabled: boolean; share_url: string }

const clamp = (v: number, min: number, max: number) => Math.min(Math.max(v, min), max);
const newId = () => Math.random().toString(36).slice(2, 10);
const round = (n: number) => Math.round(n * 10000) / 10000;

export default function Builder() {
  const { id = '' } = useParams();
  const { t } = useI18n();
  const toast = useToast();
  const copy = useCopy();
  const navigate = useNavigate();

  const [tpl, setTpl] = useState<Template | null>(null);
  const [name, setName] = useState('');
  const [roles, setRoles] = useState<Role[]>([]);
  const [fields, setFields] = useState<Field[]>([]);
  const [shareEnabled, setShareEnabled] = useState(false);
  const [data, setData] = useState<ArrayBuffer | null>(null);
  const { pdf } = usePdf(data);

  const [selected, setSelected] = useState<string | null>(null);
  const [activeRole, setActiveRole] = useState('');
  const [tool, setTool] = useState<FieldType | null>(null);
  const [saveState, setSaveState] = useState<'saved' | 'dirty' | 'saving' | 'error'>('saved');
  const [shareOpen, setShareOpen] = useState(false);
  const latest = useRef({ name, roles, fields });
  latest.current = { name, roles, fields };
  const loaded = useRef(false);
  const timer = useRef(0);

  useEffect(() => {
    loaded.current = false;
    api.get<Template>(`/templates/${id}`).then((x) => {
      setTpl(x); setName(x.name); setRoles(x.roles); setFields(x.fields); setShareEnabled(x.share_enabled); setActiveRole(x.roles[0].id);
      window.setTimeout(() => { loaded.current = true; }, 0);
    }, () => navigate('/templates', { replace: true }));
    api.bytes(`/templates/${id}/document`).then(setData, () => {});
  }, [id, navigate]);

  const save = useCallback(async (): Promise<boolean> => {
    window.clearTimeout(timer.current);
    setSaveState('saving');
    try {
      const { name, roles, fields } = latest.current;
      await api.put(`/templates/${id}`, { name: name.trim() || t('builder.untitled'), roles, fields });
      setSaveState((s) => (s === 'saving' ? 'saved' : s));
      return true;
    } catch (e) {
      setSaveState('error');
      toast(errorText(e, t), 'danger');
      return false;
    }
  }, [id, t, toast]);

  // Autosave shortly after the last change.
  useEffect(() => {
    if (!loaded.current) return;
    setSaveState('dirty');
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => { void save(); }, 700);
    return () => window.clearTimeout(timer.current);
  }, [name, roles, fields, save]);

  const update = (fid: string, patch: Partial<Field>) => setFields((list) => list.map((f) => (f.id === fid ? { ...f, ...patch } : f)));
  const remove = (fid: string) => { setFields((list) => list.filter((f) => f.id !== fid)); setSelected(null); };

  function place(type: FieldType, page: number, cx: number, cy: number) {
    const d = FIELD_DEFAULTS[type];
    const field: Field = {
      id: newId(), type, role: activeRole || roles[0].id, page, required: type !== 'checkbox' || true,
      x: round(clamp(cx - d.w / 2, 0, 1 - d.w)), y: round(clamp(cy - d.h / 2, 0, 1 - d.h)), w: d.w, h: d.h,
      ...(type === 'select' ? { options: [t('builder.option_n', { n: 1 }), t('builder.option_n', { n: 2 })] } : {}),
    };
    setFields((list) => [...list, field]);
    setSelected(field.id);
    setTool(null);
  }

  function duplicate(f: Field) {
    const copyField = { ...f, id: newId(), y: round(clamp(f.y + f.h + 0.008, 0, 1 - f.h)) };
    setFields((list) => [...list, copyField]);
    setSelected(copyField.id);
  }

  function startDrag(e: React.PointerEvent, f: Field, mode: 'move' | 'resize') {
    e.stopPropagation();
    e.preventDefault();
    setSelected(f.id);
    setActiveRole(f.role);
    const rect = (e.currentTarget as HTMLElement).closest('[data-page]')!.getBoundingClientRect();
    const sx = e.clientX, sy = e.clientY;
    const onMove = (ev: PointerEvent) => {
      const dx = (ev.clientX - sx) / rect.width, dy = (ev.clientY - sy) / rect.height;
      if (mode === 'move') update(f.id, { x: round(clamp(f.x + dx, 0, 1 - f.w)), y: round(clamp(f.y + dy, 0, 1 - f.h)) });
      else update(f.id, { w: round(clamp(f.w + dx, 0.012, 1 - f.x)), h: round(clamp(f.h + dy, 0.008, 1 - f.y)) });
    };
    const onUp = () => { window.removeEventListener('pointermove', onMove); window.removeEventListener('pointerup', onUp); };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      if (/^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return;
      if (e.key === 'Escape') { setTool(null); setSelected(null); return; }
      const f = fields.find((x) => x.id === selected);
      if (!f) return;
      const step = e.shiftKey ? 0.01 : 0.002;
      if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); remove(f.id); }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); update(f.id, { x: round(clamp(f.x - step, 0, 1 - f.w)) }); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); update(f.id, { x: round(clamp(f.x + step, 0, 1 - f.w)) }); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); update(f.id, { y: round(clamp(f.y - step, 0, 1 - f.h)) }); }
      else if (e.key === 'ArrowDown') { e.preventDefault(); update(f.id, { y: round(clamp(f.y + step, 0, 1 - f.h)) }); }
      else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'd') { e.preventDefault(); duplicate(f); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  if (!tpl) return <PageLoader />;

  const sel = fields.find((f) => f.id === selected) ?? null;
  const signersWithFields = roles.filter((r) => fields.some((f) => f.role === r.id)).length;

  async function goSend() {
    if (await save()) navigate(`/templates/${id}/send`);
  }

  async function toggleShare(next: boolean) {
    if (!(await save())) return;
    try {
      const r = await api.put<Template>(`/templates/${id}`, { share_enabled: next });
      setShareEnabled(r.share_enabled);
    } catch (e) { toast(errorText(e, t), 'danger'); }
  }

  return (
    <div className="flex h-[calc(100dvh-3.5rem)] flex-col max-md:h-[calc(100dvh-6.25rem)]">
      <div className="flex flex-wrap items-center gap-2 border-b border-line bg-surface px-3 py-2">
        <Link to="/templates" className="grid size-9 place-items-center rounded-lg text-muted hover:bg-ink/5" aria-label={t('common.back')}><ArrowLeft className="size-5 rtl:-scale-x-100" /></Link>
        <input value={name} onChange={(e) => setName(e.target.value)} maxLength={200} dir="auto" aria-label={t('builder.name')}
          className="h-9 min-w-0 flex-1 basis-40 rounded-lg border border-transparent bg-transparent px-2 text-[15px] font-semibold hover:border-line focus:border-accent focus:bg-white focus:outline-none" />
        <span className="flex items-center gap-1.5 text-[13px] text-muted" aria-live="polite" data-testid="save-state" data-state={saveState}>
          {saveState === 'saved' && <><Check className="size-4 text-ok" />{t('builder.saved')}</>}
          {(saveState === 'saving' || saveState === 'dirty') && <><Loader2 className="size-4 animate-spin" />{t('builder.saving')}</>}
          {saveState === 'error' && <><CloudOff className="size-4 text-danger" />{t('builder.save_error')}</>}
        </span>
        <Button icon={<Link2 className="size-4" />} onClick={() => setShareOpen(true)}>{t('builder.public_link')}</Button>
        <Button variant="primary" icon={<Send className="size-4 rtl:-scale-x-100" />} disabled={!fields.length} onClick={goSend} data-testid="builder-send">{t('builder.send')}</Button>
      </div>

      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        <div className={cx('relative min-h-0 flex-1 overflow-y-auto bg-canvas px-3 py-4 sm:px-6', tool && 'cursor-crosshair')} onPointerDown={() => { if (!tool) setSelected(null); }}>
          {tool && (
            <div className="sticky top-0 z-20 mx-auto mb-3 flex w-fit items-center gap-2 rounded-full bg-ink px-4 py-2 text-sm font-medium text-white shadow-pop">
              <MousePointerClick className="size-4" aria-hidden />{t('builder.place_hint', { field: t(`field.${tool}`) })}
              <button className="ms-1 grid size-6 place-items-center rounded-full hover:bg-white/15" onClick={() => setTool(null)} aria-label={t('common.cancel')}><X className="size-4" /></button>
            </div>
          )}
          <div className="mx-auto max-w-3xl space-y-4">
            {!data && <PageLoader />}
            {data && tpl.pages.map((info, i) => (
              <div key={i}
                onDragOver={(e) => { if (e.dataTransfer.types.includes('application/x-dahleh-sign-field')) e.preventDefault(); }}
                onDrop={(e) => {
                  const type = e.dataTransfer.getData('application/x-dahleh-sign-field') as FieldType;
                  if (!type) return;
                  e.preventDefault();
                  const rect = e.currentTarget.getBoundingClientRect();
                  place(type, i, (e.clientX - rect.left) / rect.width, (e.clientY - rect.top) / rect.height);
                }}>
                <PdfPage pdf={pdf} index={i} info={info}
                  onPointerDown={(e) => {
                    if (!tool) return;
                    e.stopPropagation();
                    const rect = e.currentTarget.getBoundingClientRect();
                    place(tool, i, (e.clientX - rect.left) / rect.width, (e.clientY - rect.top) / rect.height);
                  }}>
                  {fields.filter((f) => f.page === i).map((f) => {
                    const color = roleColor(roles.findIndex((r) => r.id === f.role));
                    const Icon = FIELD_ICONS[f.type];
                    const isSel = f.id === selected;
                    return (
                      <div key={f.id} data-testid={`placed-${f.type}`} onPointerDown={(e) => startDrag(e, f, 'move')}
                        className={cx('absolute flex cursor-move touch-none select-none items-center justify-center overflow-hidden rounded-[3px] border', isSel && 'z-10 ring-2 ring-offset-1')}
                        style={{ left: `${f.x * 100}%`, top: `${f.y * 100}%`, width: `${f.w * 100}%`, height: `${f.h * 100}%`, borderColor: color.solid, background: color.soft, color: color.solid, containerType: 'size', ['--tw-ring-color' as any]: color.solid }}>
                        <span className="flex items-center gap-[0.3em] px-1 font-medium leading-none" style={{ fontSize: 'clamp(7px, 46cqh, 12px)' }}>
                          <Icon style={{ width: '1.1em', height: '1.1em', flexShrink: 0 }} aria-hidden />
                          {f.type !== 'checkbox' && <span className="truncate">{f.label || t(`field.${f.type}`)}{f.required ? ' *' : ''}</span>}
                        </span>
                        {isSel && <span onPointerDown={(e) => startDrag(e, f, 'resize')} className="absolute bottom-0 right-0 size-3 cursor-nwse-resize rounded-tl-sm" style={{ background: color.solid }} data-testid="resize-handle" />}
                      </div>
                    );
                  })}
                </PdfPage>
              </div>
            ))}
          </div>
        </div>

        <aside className="shrink-0 overflow-y-auto border-line bg-surface max-lg:max-h-[42%] max-lg:border-t lg:w-80 lg:border-s">
          <section className="border-b border-line p-4">
            <h2 className="mb-2 text-[13px] font-semibold uppercase tracking-wide text-muted">{t('builder.signers')}</h2>
            <div className="space-y-1.5">
              {roles.map((r, i) => (
                <div key={r.id} className={cx('flex items-center gap-2 rounded-lg border px-2 py-1', activeRole === r.id ? 'border-line-strong bg-canvas' : 'border-transparent')}>
                  <button className="grid size-6 shrink-0 place-items-center" onClick={() => setActiveRole(r.id)} aria-label={t('builder.select_signer', { name: r.name })} aria-pressed={activeRole === r.id}>
                    <span className="size-3.5 rounded-full ring-2 ring-offset-1" style={{ background: roleColor(i).solid, ['--tw-ring-color' as any]: activeRole === r.id ? roleColor(i).solid : 'transparent' }} />
                  </button>
                  <input value={r.name} maxLength={60} dir="auto" onFocus={() => setActiveRole(r.id)} aria-label={t('builder.signer_name')}
                    onChange={(e) => setRoles((list) => list.map((x) => (x.id === r.id ? { ...x, name: e.target.value } : x)))}
                    onBlur={(e) => { if (!e.target.value.trim()) setRoles((list) => list.map((x) => (x.id === r.id ? { ...x, name: t('builder.default_role', { n: i + 1 }) } : x))); }}
                    className="h-8 min-w-0 flex-1 rounded-md border border-transparent bg-transparent px-1.5 text-sm font-medium hover:border-line focus:border-accent focus:bg-white focus:outline-none" />
                  {roles.length > 1 && (
                    <button className="grid size-7 place-items-center rounded-md text-muted hover:bg-danger-soft hover:text-danger" aria-label={t('builder.remove_signer')}
                      onClick={() => {
                        setFields((list) => list.filter((f) => f.role !== r.id));
                        setRoles((list) => list.filter((x) => x.id !== r.id));
                        if (activeRole === r.id) setActiveRole(roles.find((x) => x.id !== r.id)!.id);
                      }}><X className="size-4" /></button>
                  )}
                </div>
              ))}
            </div>
            {roles.length < 10 && (
              <Button size="sm" variant="ghost" className="mt-2" icon={<Plus className="size-4" />} data-testid="add-signer" onClick={() => {
                const rid = `r${newId()}`;
                setRoles((list) => [...list, { id: rid, name: t('builder.default_role', { n: list.length + 1 }) }]);
                setActiveRole(rid);
              }}>{t('builder.add_signer')}</Button>
            )}
          </section>

          <section className="border-b border-line p-4">
            <h2 className="mb-1 text-[13px] font-semibold uppercase tracking-wide text-muted">{t('builder.fields')}</h2>
            <p className="hint mb-3">{t('builder.fields_hint', { name: roles.find((r) => r.id === activeRole)?.name ?? '' })}</p>
            <div className="grid grid-cols-2 gap-1.5">
              {FIELD_TYPES.map((type) => {
                const Icon = FIELD_ICONS[type];
                return (
                  <button key={type} draggable data-testid={`tool-${type}`}
                    onDragStart={(e) => { e.dataTransfer.setData('application/x-dahleh-sign-field', type); e.dataTransfer.effectAllowed = 'copy'; }}
                    onClick={() => setTool(tool === type ? null : type)}
                    className={cx('flex h-10 items-center gap-2 rounded-lg border px-2.5 text-start text-sm font-medium transition-colors', tool === type ? 'border-accent bg-accent-soft text-accent-strong' : 'border-line bg-white text-ink-2 hover:border-line-strong hover:bg-canvas')}>
                    <Icon className="size-4 shrink-0" aria-hidden /><span className="truncate">{t(`field.${type}`)}</span>
                  </button>
                );
              })}
            </div>
          </section>

          {sel && (
            <section className="p-4">
              <h2 className="mb-3 text-[13px] font-semibold uppercase tracking-wide text-muted">{t('builder.properties')} · {t(`field.${sel.type}`)}</h2>
              <div className="space-y-3">
                <FormField label={t('builder.filled_by')}>
                  <select className="field-input" value={sel.role} onChange={(e) => { update(sel.id, { role: e.target.value }); setActiveRole(e.target.value); }}>
                    {roles.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
                  </select>
                </FormField>
                <FormField label={t('builder.label')} hint={t('builder.label_hint')}>
                  <input className="field-input" dir="auto" maxLength={80} value={sel.label ?? ''} onChange={(e) => update(sel.id, { label: e.target.value || undefined })} />
                </FormField>
                {sel.type === 'select' && (
                  <FormField label={t('builder.options')} hint={t('builder.options_hint')}>
                    <textarea className="field-input" rows={4} dir="auto" defaultValue={(sel.options ?? []).join('\n')} key={sel.id}
                      onChange={(e) => { const opts = e.target.value.split('\n').map((s) => s.trim()).filter(Boolean).slice(0, 30); if (opts.length) update(sel.id, { options: opts }); }} />
                  </FormField>
                )}
                <label className="flex items-center gap-2.5 text-sm font-medium">
                  <input type="checkbox" className="size-4 accent-accent" checked={sel.required} onChange={(e) => update(sel.id, { required: e.target.checked })} />
                  {t('builder.required')}
                </label>
                <div className="flex gap-2 pt-1">
                  <Button size="sm" icon={<Copy className="size-4" />} onClick={() => duplicate(sel)}>{t('tpl.duplicate')}</Button>
                  <Button size="sm" variant="danger" icon={<Trash2 className="size-4" />} onClick={() => remove(sel.id)}>{t('common.delete')}</Button>
                </div>
              </div>
            </section>
          )}
          {!sel && fields.length === 0 && <p className="hint p-4">{t('builder.empty_hint')}</p>}
        </aside>
      </div>

      {shareOpen && (
        <Modal title={t('builder.public_link')} onClose={() => setShareOpen(false)}>
          <p className="text-sm text-muted">{t('builder.public_link_text')}</p>
          {signersWithFields > 1 ? (
            <p className="mt-3 rounded-lg bg-warn-soft px-3 py-2 text-sm text-warn">{t('builder.public_link_single')}</p>
          ) : fields.length === 0 ? (
            <p className="mt-3 rounded-lg bg-warn-soft px-3 py-2 text-sm text-warn">{t('builder.public_link_nofields')}</p>
          ) : (
            <>
              <label className="mt-4 flex items-center gap-2.5 text-sm font-medium">
                <input type="checkbox" className="size-4 accent-accent" checked={shareEnabled} onChange={(e) => toggleShare(e.target.checked)} data-testid="share-toggle" />
                {t('builder.public_link_enable')}
              </label>
              {shareEnabled && (
                <div className="mt-3 flex gap-2">
                  <input readOnly className="field-input ltr mono" value={tpl.share_url} onFocus={(e) => e.target.select()} data-testid="share-url" />
                  <Button icon={<Copy className="size-4" />} onClick={() => copy(tpl.share_url, t('share.link_copied'))}>{t('common.copy')}</Button>
                </div>
              )}
            </>
          )}
        </Modal>
      )}
    </div>
  );
}
