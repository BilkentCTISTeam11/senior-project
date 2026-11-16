import { type InputHTMLAttributes, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { isApiError } from '../../api/client';
import { Button } from '../../components/ui/Button';
import { cn } from '../../lib/cn';
import { AdminCard } from '../components/AdminCard';
import { AdminWrite } from '../components/AdminWrite';
import { formatDayTime } from '../format';
import { type ModularSystemDetail, useCreateModularRevision, useModularRevisionPayload } from '../modular.api';
import {
  type RevDraft,
  addFinish,
  addModule,
  addPreset,
  asFormDraft,
  cmToM,
  draftReasons,
  emptyDraft,
  footprintBreaks,
  formatDraft,
  mToCm,
  moduleTypesFor,
  nudgesOf,
  parseDraftJson,
  profileOf,
  reasonText,
  removeModule,
  sameDraftText,
  reshapeModule,
  setNudge,
  updateModule,
} from '../modular.logic';
import { adminButton, adminControl } from '../styles';
import { ModularError } from './ModularError';

const draftKey = (id: string) => `renoda.modular.draft.${id}`;
const small = 'h-9 px-2 text-[13px]';
const linkAction = 'text-xs font-semibold text-copper-600 hover:underline disabled:text-ink-300 disabled:no-underline';

function readStored(id: string): { baseRev: number | null; text: string } | null {
  try {
    const raw = window.localStorage.getItem(draftKey(id));
    if (!raw) return null;
    const v = JSON.parse(raw) as { baseRev?: unknown; text?: unknown };
    return typeof v.text === 'string' && (v.baseRev === null || typeof v.baseRev === 'number') ? { baseRev: v.baseRev, text: v.text } : null;
  } catch {
    return null;
  }
}
function writeStored(id: string, value: { baseRev: number | null; text: string } | null) {
  try {
    if (value) window.localStorage.setItem(draftKey(id), JSON.stringify(value));
    else window.localStorage.removeItem(draftKey(id));
  } catch {
    // Storage can be blocked (private window); the draft then lives in memory only.
  }
}

/** A centimetre field that keeps what is typed ("138.") and writes metres (rounded to 1e-4) on every valid change. */
export function CmInput({ valueM, onChangeM, label, id }: { valueM: number; onChangeM: (m: number) => void; label: string; id?: string }) {
  const [text, setText] = useState(String(mToCm(valueM)));
  const [seen, setSeen] = useState(valueM);
  // A value changed from outside (JSON edit, type change): show it, unless it is what the field already says.
  if (seen !== valueM) {
    setSeen(valueM);
    if (cmToM(Number(text.replace(',', '.'))) !== valueM) setText(String(mToCm(valueM)));
  }
  return (
    <input
      id={id}
      aria-label={label}
      inputMode="decimal"
      className={cn(adminControl, small, 'w-[84px]')}
      value={text}
      onChange={(e) => {
        setText(e.target.value);
        const n = Number(e.target.value.replace(',', '.'));
        if (e.target.value.trim() !== '' && Number.isFinite(n) && n > 0) onChangeM(cmToM(n));
      }}
    />
  );
}

const parseNumber = (text: string): number | null => {
  const n = Number(text.replace(',', '.'));
  return text.trim() === '' || text.trim() === '-' || !Number.isFinite(n) ? null : n;
};

/**
 * A text field over a parsed value: it keeps what is typed ("a," or "-") and writes the value on every valid parse. The text
 * is replaced only when the value changed from outside to something the text does not already parse to, or on blur.
 */
export function ParsedInput<T>({
  value,
  format,
  parse,
  same,
  onValue,
  ...props
}: { value: T; format: (v: T) => string; parse: (text: string) => T | null; same: (a: T, b: T) => boolean; onValue: (v: T) => void } & Omit<
  InputHTMLAttributes<HTMLInputElement>,
  'value' | 'onChange' | 'onBlur'
>) {
  const shown = format(value);
  const [text, setText] = useState(shown);
  const [seen, setSeen] = useState(shown);
  if (seen !== shown) {
    setSeen(shown);
    const parsed = parse(text);
    if (parsed === null || !same(parsed, value)) setText(shown);
  }
  return (
    <input
      {...props}
      value={text}
      onChange={(e) => {
        setText(e.target.value);
        const parsed = parse(e.target.value);
        if (parsed !== null) onValue(parsed);
      }}
      onBlur={() => setText(shown)}
    />
  );
}

const rowKeyOf = (reason: string) => reason.split(':').slice(1);

/** MOD-2 §3 Modüller: the next revision's payload, as a form or JSON over one draft (the JSON text is the single state). */
export function ModulesTab({ system }: { system: ModularSystemDetail }) {
  const { t } = useTranslation();
  const save = useCreateModularRevision(system.id);
  const serverText = useMemo(() => formatDraft(system.currentRevision?.payload ?? emptyDraft()), [system.currentRevision]);
  const [loadedRev, setLoadedRev] = useState<number | null>(system.currentRev);
  const [initial] = useState(() => {
    const stored = readStored(system.id);
    return stored && stored.baseRev === system.currentRev && !sameDraftText(stored.text, serverText) ? stored.text : null;
  });
  const [text, setText] = useState(initial ?? serverText);
  const [restored, setRestored] = useState(initial !== null);
  const [view, setView] = useState<'form' | 'json'>('form');
  const [serverReasons, setServerReasons] = useState<string[]>([]);
  const [saveError, setSaveError] = useState<unknown>(null);
  const [saved, setSaved] = useState(false);
  const [openRev, setOpenRev] = useState<number | null>(null);

  const parsed = useMemo(() => parseDraftJson(text), [text]);
  const draft = useMemo(() => (parsed.ok ? asFormDraft(parsed.value) : null), [parsed]);
  // MOD-9c: the kind's type rules (`type-kind`, `free-kind`) are checked before the save, as the server checks them.
  const reasons = useMemo(() => (parsed.ok ? draftReasons(parsed.value, system.kind) : []), [parsed, system.kind]);
  const breaks = useMemo(() => (draft ? footprintBreaks(draft, system.mapping) : []), [draft, system.mapping]);
  const dirty = !sameDraftText(text, serverText);

  useEffect(() => {
    writeStored(system.id, dirty ? { baseRev: loadedRev, text } : null);
  }, [system.id, dirty, loadedRev, text]);

  const edit = (next: string) => {
    setText(next);
    setSaved(false);
    setServerReasons([]);
    setSaveError(null);
  };
  const commit = (next: RevDraft) => edit(formatDraft(next));
  const conflict = isApiError(saveError) && saveError.code === 'MODULAR_REVISION_CONFLICT';
  const canSave = parsed.ok && reasons.length === 0 && !save.isPending;

  const onSave = () => {
    if (!parsed.ok || !canSave) return;
    save.mutate(
      { baseRev: loadedRev, payload: parsed.value as Record<string, unknown> },
      {
        onSuccess: (res) => {
          setLoadedRev(res.currentRev);
          setSaved(true);
          setSaveError(null);
          setServerReasons([]);
        },
        onError: (error) => {
          setSaveError(error);
          const found = isApiError(error) && error.code === 'MODULAR_PAYLOAD_INVALID' && typeof error.details === 'object' && error.details !== null ? (error.details as { reasons?: unknown }).reasons : [];
          setServerReasons(Array.isArray(found) ? found.filter((r): r is string => typeof r === 'string') : []);
        },
      },
    );
  };

  const loadLatest = () => {
    setText(serverText);
    setLoadedRev(system.currentRev);
    setSaveError(null);
    setServerReasons([]);
    setRestored(false);
  };

  const allReasons = [...new Set([...reasons, ...serverReasons])];
  const forRow = (key: string) => allReasons.filter((r) => rowKeyOf(r).includes(key));
  const rowless = allReasons.filter((r) => view === 'json' || !draft || ![...draft.modules.map((m) => m.key), ...draft.finishes.map((f) => f.key), ...draft.presets.map((p) => p.key)].some((k) => rowKeyOf(r).includes(k)));

  return (
    <div className="space-y-6">
      <p className="text-[13px] text-ink-500">{t('admin.modular.modules.immutable')}</p>
      {restored && (
        <p role="status" className="flex flex-wrap items-center gap-3 rounded-xl border border-ink-200 bg-white px-4 py-3 text-[13px] text-ink-700">
          {t('admin.modular.modules.restored')}
          <button type="button" className={linkAction} onClick={loadLatest}>
            {t('admin.modular.modules.discard')}
          </button>
        </p>
      )}

      <div role="group" aria-label={t('admin.modular.modules.viewLabel')} className="flex gap-2">
        {(['form', 'json'] as const).map((v) => (
          <button
            key={v}
            type="button"
            aria-pressed={view === v}
            onClick={() => setView(v)}
            className={cn('rounded-full px-3 py-[7px] text-xs font-semibold', view === v ? 'bg-ink-950 text-white' : 'bg-white text-ink-700 hover:bg-ink-100')}
          >
            {t(`admin.modular.modules.views.${v}`)}
          </button>
        ))}
      </div>

      {view === 'json' || !draft ? (
        <JsonView text={text} onChange={edit} parsed={parsed} formBlocked={view === 'form' && !draft} />
      ) : (
        <FormView draft={draft} kind={system.kind} onChange={commit} forRow={forRow} />
      )}

      {rowless.length > 0 && (
        <ul role="alert" className="list-disc space-y-1 pl-5 text-sm text-danger-600" aria-label={t('admin.modular.modules.issues')}>
          {rowless.map((r) => (
            <li key={r}>{reasonText(t, r)}</li>
          ))}
        </ul>
      )}
      {breaks.length > 0 && (
        <div role="status" className="space-y-1 rounded-xl border border-[#b86e14]/40 bg-[#fcf0cc]/50 px-4 py-3 text-[13px] text-[#8a540f]">
          <p className="font-semibold">{t('admin.modular.modules.breaks')}</p>
          <ul className="list-disc pl-5">
            {breaks.map((b) => (
              <li key={`${b.moduleKey}|${b.finishKey}`}>{t('admin.modular.modules.breakRow', { module: b.moduleKey, finish: b.finishKey, dw: b.dw, dd: b.dd })}</li>
            ))}
          </ul>
        </div>
      )}

      {saveError !== null && <ModularError error={saveError} hideReasons />}
      {conflict && (
        <Button variant="secondary" className={adminButton.secondary} onClick={loadLatest}>
          {t('admin.modular.modules.loadLatest')}
        </Button>
      )}
      {saved && (
        <p role="status" className="text-sm text-[#1a8552]">
          {t('admin.modular.modules.saved')}
        </p>
      )}
      <div className="flex flex-wrap items-center justify-end gap-3">
        {!canSave && !save.isPending && reasons.length > 0 && <p className="text-xs text-ink-500">{t('admin.modular.modules.saveBlocked', { count: reasons.length })}</p>}
        <AdminWrite>
          <Button variant="primary" className={adminButton.primary} disabled={!canSave} loading={save.isPending} onClick={onSave}>
            {t('admin.modular.modules.save')}
          </Button>
        </AdminWrite>
      </div>

      <History system={system} openRev={openRev} setOpenRev={setOpenRev} onStart={(payload) => { edit(formatDraft(payload)); setView('form'); }} />
    </div>
  );
}

function JsonView({ text, onChange, parsed, formBlocked }: { text: string; onChange: (v: string) => void; parsed: ReturnType<typeof parseDraftJson>; formBlocked: boolean }) {
  const { t } = useTranslation();
  return (
    <AdminCard title={t('admin.modular.modules.jsonTitle')} subtitle={formBlocked ? t('admin.modular.modules.formBlocked') : t('admin.modular.modules.jsonHint')}>
      <AdminWrite>
        <textarea
          aria-label={t('admin.modular.modules.jsonTitle')}
          spellCheck={false}
          rows={22}
          value={text}
          onChange={(e) => onChange(e.target.value)}
          className={cn(adminControl, 'h-auto min-h-[320px] py-2 font-mono text-xs')}
        />
      </AdminWrite>
      {!parsed.ok && (
        <p role="alert" className="mt-2 text-sm text-danger-600">
          {t('admin.modular.modules.parseError', { line: parsed.line, column: parsed.column })}
        </p>
      )}
    </AdminCard>
  );
}

function FormView({ draft, kind, onChange, forRow }: { draft: RevDraft; kind: ModularSystemDetail['kind']; onChange: (d: RevDraft) => void; forRow: (key: string) => string[] }) {
  const { t } = useTranslation();
  const lbl = (field: string, kind: 'moduleRow' | 'finishRow' | 'presetRow', i: number) => `${t(`admin.modular.modules.${field}`)} (${t(`admin.modular.modules.${kind}`, { n: i + 1 })})`;
  const rowIssues = (key: string) =>
    forRow(key).map((r) => (
      <p key={r} className="text-xs text-danger-600">
        {reasonText(t, r)}
      </p>
    ));
  return (
    <div className="space-y-6">
      <AdminCard
        title={t('admin.modular.modules.moduleTable', { count: draft.modules.length })}
        actions={
          <AdminWrite>
            <Button variant="secondary" className={adminButton.secondary} disabled={draft.modules.length >= 16} onClick={() => onChange(addModule(draft, kind))}>
              {t('admin.modular.modules.addModule')}
            </Button>
          </AdminWrite>
        }
      >
        <AdminWrite>
          <div className="space-y-4">
            {draft.modules.map((m, i) => {
              const profile = profileOf(m);
              const nudges = nudgesOf(m);
              return (
                <div key={i} data-testid={`module-${i}`} className="space-y-2 rounded-xl border border-ink-200 p-3">
                  <div className="flex flex-wrap items-end gap-2">
                    <Labeled label={t('admin.modular.modules.key')}>
                      <input className={cn(adminControl, small, 'w-[140px]')} aria-label={lbl('key', 'moduleRow', i)} value={m.key} onChange={(e) => onChange(updateModule(draft, i, { ...m, key: e.target.value }))} />
                    </Labeled>
                    <Labeled label={t('admin.modular.modules.type')}>
                      <select
                        className={cn(adminControl, small, 'w-[190px]')}
                        aria-label={lbl('type', 'moduleRow', i)}
                        value={m.moduleType}
                        onChange={(e) => onChange(updateModule(draft, i, reshapeModule(m, { moduleType: e.target.value as RevDraft['modules'][number]['moduleType'] })))}
                      >
                        {/* MOD-9c: only the system kind's types (a storage system: Ünite, Köşe ünite). */}
                        {moduleTypesFor(kind, m.moduleType).map((type) => (
                          <option key={type} value={type}>
                            {t(`admin.modular.moduleTypes.${type}`)}
                          </option>
                        ))}
                      </select>
                    </Labeled>
                    <Labeled label={t('admin.modular.modules.labelTr')}>
                      <input className={cn(adminControl, small, 'w-[150px]')} aria-label={lbl('labelTr', 'moduleRow', i)} value={m.labelTr} onChange={(e) => onChange(updateModule(draft, i, { ...m, labelTr: e.target.value }))} />
                    </Labeled>
                    <Labeled label={t('admin.modular.modules.labelEn')}>
                      <input className={cn(adminControl, small, 'w-[150px]')} aria-label={lbl('labelEn', 'moduleRow', i)} value={m.labelEn} onChange={(e) => onChange(updateModule(draft, i, { ...m, labelEn: e.target.value }))} />
                    </Labeled>
                    <Labeled label={t('admin.modular.modules.width')}>
                      <CmInput label={lbl('width', 'moduleRow', i)} valueM={m.footprint.w} onChangeM={(w) => onChange(updateModule(draft, i, reshapeModule(m, { footprint: { w, d: m.footprint.d } })))} />
                    </Labeled>
                    <Labeled label={t('admin.modular.modules.depth')}>
                      <CmInput label={lbl('depth', 'moduleRow', i)} valueM={m.footprint.d} onChangeM={(d) => onChange(updateModule(draft, i, reshapeModule(m, { footprint: { w: m.footprint.w, d } })))} />
                    </Labeled>
                    <button type="button" className={linkAction} onClick={() => onChange(removeModule(draft, i))}>
                      {t('admin.modular.modules.remove')}
                    </button>
                  </div>
                  <div className="flex flex-wrap items-center gap-3 text-xs text-ink-700">
                    {profile === null ? (
                      <span>{t('admin.modular.modules.profileCustom')}</span>
                    ) : (
                      <Labeled label={t('admin.modular.modules.profile')}>
                        <input className={cn(adminControl, small, 'w-[110px]')} aria-label={lbl('profile', 'moduleRow', i)} value={profile} onChange={(e) => onChange(updateModule(draft, i, reshapeModule(m, { profile: e.target.value })))} />
                      </Labeled>
                    )}
                    {m.connectors.map((c) => (
                      <span key={c.key} className="flex items-center gap-1.5" data-testid={`connector-${i}-${c.key}`}>
                        <span className="font-mono">{c.key}</span>
                        <span>{t(`admin.modular.sides.${c.side}`)}</span>
                        {c.side === 'FRONT' ? (
                          <span className="text-ink-500">{t('admin.modular.modules.fixed')}</span>
                        ) : (
                          <label className="flex items-center gap-1">
                            {t('admin.modular.modules.nudge')}
                            <ParsedInput
                              inputMode="decimal"
                              disabled={profile === null}
                              aria-label={t('admin.modular.modules.nudgeFor', { key: c.key })}
                              className={cn(adminControl, small, 'w-[76px]')}
                              value={mToCm(nudges[c.key] ?? 0)}
                              format={(n) => String(n)}
                              parse={parseNumber}
                              same={(a, b) => a === b}
                              onValue={(n) => onChange(updateModule(draft, i, setNudge(m, c.key, n)))}
                            />
                            cm
                          </label>
                        )}
                      </span>
                    ))}
                  </div>
                  {rowIssues(m.key)}
                </div>
              );
            })}
          </div>
        </AdminWrite>
      </AdminCard>

      <AdminCard
        title={t('admin.modular.modules.finishTable', { count: draft.finishes.length })}
        actions={
          <AdminWrite>
            <Button variant="secondary" className={adminButton.secondary} disabled={draft.finishes.length >= 48} onClick={() => onChange(addFinish(draft))}>
              {t('admin.modular.modules.addFinish')}
            </Button>
          </AdminWrite>
        }
      >
        <AdminWrite>
          <div className="space-y-2">
            {draft.finishes.map((f, i) => (
              <div key={i} className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <input className={cn(adminControl, small, 'w-[130px]')} aria-label={lbl('key', 'finishRow', i)} value={f.key} onChange={(e) => onChange({ ...draft, finishes: draft.finishes.map((x, j) => (j === i ? { ...x, key: e.target.value } : x)) })} />
                  <input className={cn(adminControl, small, 'w-[150px]')} aria-label={lbl('labelTr', 'finishRow', i)} value={f.labelTr} onChange={(e) => onChange({ ...draft, finishes: draft.finishes.map((x, j) => (j === i ? { ...x, labelTr: e.target.value } : x)) })} />
                  <input className={cn(adminControl, small, 'w-[150px]')} aria-label={lbl('labelEn', 'finishRow', i)} value={f.labelEn} onChange={(e) => onChange({ ...draft, finishes: draft.finishes.map((x, j) => (j === i ? { ...x, labelEn: e.target.value } : x)) })} />
                  <input
                    className={cn(adminControl, small, 'w-[100px] font-mono')}
                    aria-label={lbl('colour', 'finishRow', i)}
                    placeholder="#aabbcc"
                    value={f.colourHex ?? ''}
                    onChange={(e) =>
                      onChange({
                        ...draft,
                        finishes: draft.finishes.map((x, j) => {
                          if (j !== i) return x;
                          const { colourHex: _c, ...rest } = x;
                          return e.target.value ? { ...rest, colourHex: e.target.value } : rest;
                        }),
                      })
                    }
                  />
                  {i === 0 && <span className="rounded-full bg-copper-100 px-2.5 py-1 text-[11px] font-semibold text-ink-900">{t('admin.modular.modules.default')}</span>}
                  <button type="button" className={linkAction} onClick={() => onChange({ ...draft, finishes: draft.finishes.filter((_, j) => j !== i) })}>
                    {t('admin.modular.modules.remove')}
                  </button>
                </div>
                {rowIssues(f.key)}
              </div>
            ))}
          </div>
        </AdminWrite>
      </AdminCard>

      <AdminCard
        title={t('admin.modular.modules.presetTable', { count: draft.presets.length })}
        actions={
          <AdminWrite>
            <Button variant="secondary" className={adminButton.secondary} disabled={draft.presets.length >= 16} onClick={() => onChange(addPreset(draft))}>
              {t('admin.modular.modules.addPreset')}
            </Button>
          </AdminWrite>
        }
      >
        <AdminWrite>
          <div className="space-y-3">
            {draft.presets.map((p, i) => {
              const set = (patch: Partial<RevDraft['presets'][number]>) => onChange({ ...draft, presets: draft.presets.map((x, j) => (j === i ? { ...x, ...patch } : x)) });
              return (
                <div key={i} className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <input className={cn(adminControl, small, 'w-[130px]')} aria-label={lbl('key', 'presetRow', i)} value={p.key} onChange={(e) => set({ key: e.target.value })} />
                    <input className={cn(adminControl, small, 'w-[150px]')} aria-label={lbl('labelTr', 'presetRow', i)} value={p.labelTr} onChange={(e) => set({ labelTr: e.target.value })} />
                    <select className={cn(adminControl, small, 'w-[130px]')} aria-label={lbl('shape', 'presetRow', i)} value={p.shape} onChange={(e) => set({ shape: e.target.value as typeof p.shape })}>
                      {(['STRAIGHT', 'L_LEFT', 'L_RIGHT'] as const).map((s) => (
                        <option key={s} value={s}>
                          {t(`admin.modular.shapes.${s}`)}
                        </option>
                      ))}
                    </select>
                    <ParsedInput
                      className={cn(adminControl, small, 'min-w-[220px] flex-1 font-mono')}
                      aria-label={lbl('chain', 'presetRow', i)}
                      placeholder={t('admin.modular.modules.chainHint')}
                      value={p.chain}
                      format={(chain) => chain.join(', ')}
                      parse={(text) => text.split(',').map((k) => k.trim()).filter(Boolean)}
                      same={(a, b) => a.length === b.length && a.every((k, n) => k === b[n])}
                      onValue={(chain) => set({ chain })}
                    />
                    <button type="button" className={linkAction} onClick={() => onChange({ ...draft, presets: draft.presets.filter((_, j) => j !== i) })}>
                      {t('admin.modular.modules.remove')}
                    </button>
                  </div>
                  {rowIssues(p.key)}
                </div>
              );
            })}
          </div>
        </AdminWrite>
      </AdminCard>

      <AdminCard title={t('admin.modular.modules.rules')}>
        <AdminWrite>
          <div className="flex flex-wrap gap-4">
            <Labeled label={t('admin.modular.modules.maxModules')}>
              <input
                type="number"
                min={1}
                max={8}
                className={cn(adminControl, small, 'w-[90px]')}
                aria-label={t('admin.modular.modules.maxModules')}
                value={draft.rules.maxModules}
                onChange={(e) => onChange({ ...draft, rules: { ...draft.rules, maxModules: Number(e.target.value) } })}
              />
            </Labeled>
            <Labeled label={t('admin.modular.modules.openEnd')}>
              <select className={cn(adminControl, small, 'w-[200px]')} aria-label={t('admin.modular.modules.openEnd')} value={draft.rules.openEnd} onChange={(e) => onChange({ ...draft, rules: { ...draft.rules, openEnd: e.target.value as RevDraft['rules']['openEnd'] } })}>
                {(['WARN', 'BLOCK', 'ALLOW'] as const).map((rule) => (
                  <option key={rule} value={rule}>
                    {t(`admin.modular.modules.openEndOptions.${rule}`)}
                  </option>
                ))}
              </select>
            </Labeled>
          </div>
        </AdminWrite>
      </AdminCard>
    </div>
  );
}

function Labeled({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1">
      <span className="block text-[11px] font-semibold text-ink-500">{label}</span>
      {children}
    </div>
  );
}

function History({ system, openRev, setOpenRev, onStart }: { system: ModularSystemDetail; openRev: number | null; setOpenRev: (r: number | null) => void; onStart: (payload: unknown) => void }) {
  const { t } = useTranslation();
  return (
    <AdminCard title={t('admin.modular.modules.history')}>
      {system.revisions.length === 0 ? (
        <p className="text-sm text-ink-500">{t('admin.modular.modules.noRevisions')}</p>
      ) : (
        <ul className="space-y-3">
          {system.revisions.map((r) => (
            <li key={r.rev} className="space-y-2">
              <div className="flex flex-wrap items-center gap-3 text-sm">
                <span className="font-semibold text-ink-950">{t('admin.modular.rev', { rev: r.rev })}</span>
                <span className="text-ink-500">{formatDayTime(r.createdAt)}</span>
                <button type="button" className={linkAction} onClick={() => setOpenRev(openRev === r.rev ? null : r.rev)} aria-expanded={openRev === r.rev}>
                  {t('admin.modular.modules.view')}
                </button>
              </div>
              {openRev === r.rev && <RevisionView system={system} rev={r.rev} onStart={onStart} />}
            </li>
          ))}
        </ul>
      )}
    </AdminCard>
  );
}

function RevisionView({ system, rev, onStart }: { system: ModularSystemDetail; rev: number; onStart: (payload: unknown) => void }) {
  const { t } = useTranslation();
  const isCurrent = system.currentRevision?.rev === rev;
  const remote = useModularRevisionPayload(system.id, rev, !isCurrent);
  const payload = isCurrent ? system.currentRevision!.payload : remote.data;
  if (!isCurrent && remote.isPending) return <p className="text-xs text-ink-500">{t('common.loading')}</p>;
  if (!payload) return <p className="text-xs text-ink-500">{t('admin.modular.modules.revisionUnavailable')}</p>;
  return (
    <div className="space-y-2">
      <pre className="max-h-[320px] overflow-auto rounded-lg bg-ink-100 p-3 font-mono text-xs text-ink-900">{formatDraft(payload)}</pre>
      <AdminWrite>
        <Button variant="secondary" className={adminButton.secondary} onClick={() => onStart(payload)}>
          {t('admin.modular.modules.startFrom')}
        </Button>
      </AdminWrite>
    </div>
  );
}
