/**
 * CV3-09 §7.2 (09h) / CV3-09m (09m1) — the storage tool's sheet, on the kitchen shell (a non-modal sheet; the 3D view stays usable).
 * While there is no run it shows the creation flow (`StorageCreateFlow`: wall, type and size, interior, look, "Oluştur" = one undo
 * step); once the tool is on a run it shows the run sheet: height and "Tavana kadar", depth, front style, top box, panel count, metal,
 * glass tint and decor for the whole run, the three finish pickers (`KitchenLookRow` with the storage target), the modules (list,
 * "Modül ekle") and "Hepsini kapat". Every scene write is a run action of the kitchen channel (`createStorage`, `setStorageRun`,
 * `setLook`, `insertModule`...); this file holds the shell and the run step. The module sheet and the interior editor are 09i; prices
 * are 09j; the edit screen's redesign is 09m2.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useMe } from '../auth/auth.api';
import { cn } from '../lib/cn';
import { glassTintLook, metalLookOf } from './materials';
import { useEditorStore } from './editor.store';
import { kitchenRefusalText, STORAGE_LINE_SLUG } from './kitchen';
import { ChipRadios, PRESS, PRESS_DARK, Toggle } from './KitchenControls';
import { KitchenLookRow } from './KitchenLookRow';
import { KitchenModuleList } from './KitchenModuleList';
import { KitchenAddModule } from './KitchenTargetList';
import { selectSteadyScene } from './kitchenPreview';
import { Sheet } from './sheets/Sheet';
import { runFitsCeiling, sizeChoices, STORAGE_LOOK_KINDS, STORAGE_PRESETS, storageRunChoices, storageTemplateCandidates, type StoragePresetKey, type StorageRunPatch } from './storage';
import { StorageCreateFlow } from './StorageCreateFlow';
import { useStorageView } from './storageView.store';
import { useSheetHeightReport } from './useSheetHeightReport';

const sectionClass = 'mt-4 first:mt-0';
const legendClass = 'mb-1.5 text-[13px] font-semibold text-ink-950';
const cmOf = (m: number) => Math.round(m * 100);
const CEILING = 'ceiling';

/** A colour dot before a chip's text (metal, glass tint): the registry's own colour of the option. */
function Dot({ hex }: { hex: string }) {
  return <span aria-hidden className="mr-2 inline-block size-3.5 rounded-full ring-1 ring-ink-500" style={{ backgroundColor: hex }} />;
}

export function StorageSheet({ onClose, onSave }: { onClose: () => void; onSave?: () => Promise<void> }) {
  const { t } = useTranslation();
  const tool = useEditorStore((s) => s.storageTool);
  const status = useEditorStore((s) => s.storageCatalog.status);
  const seedKeys = useEditorStore((s) => s.storageCatalog.seedKeys);
  const loadLineCatalog = useEditorStore((s) => s.loadLineCatalog);
  const templates = useEditorStore((s) => s.templates);
  const room = useEditorStore((s) => s.room);
  const scene = useEditorStore(selectSteadyScene);
  const stored = useEditorStore((s) => s.storageDraft);
  const setDraft = useEditorStore((s) => s.setStorageDraft);
  const setRunId = useEditorStore((s) => s.setStorageRunId);
  const setStep = useEditorStore((s) => s.setStorageStep);
  const setStorageRun = useEditorStore((s) => s.setStorageRun);
  const me = useMe();
  const limit = me.data?.entitlements.placementsPerDesign.limit ?? null;
  const anyOpen = useStorageView((s) => s.order.length > 0);

  const preset: StoragePresetKey = tool?.preset ?? 'wardrobe-hinged';
  const runId = tool?.runId ?? null;
  const runExists = !!runId && !!scene?.kitchenRuns?.some((r) => r.id === runId);
  // The run step is derived: a run the tool is on (created here or picked from the hub); undo of its creation falls back to the flow.
  const step: 'flow' | 'run' = runExists ? 'run' : 'flow';
  const [note, setNote] = useState('');
  const [flowLive, setFlowLive] = useState('');
  const onLive = useCallback((text: string) => setFlowLive(text), []);
  const heading = useRef<HTMLHeadingElement>(null);
  const mounted = useRef(false);
  useEffect(() => {
    if (!mounted.current) {
      mounted.current = true;
      return;
    }
    heading.current?.focus();
  }, [step]);

  useEffect(() => {
    if (status === 'idle') void loadLineCatalog(STORAGE_LINE_SLUG);
  }, [status, loadLineCatalog]);
  useEffect(() => {
    if (!useEditorStore.getState().storageDraft && !runId) setDraft({ preset, picks: [] });
  }, [setDraft, preset, runId]);
  useSheetHeightReport('storage-sheet');

  const spec = STORAGE_PRESETS[stored?.preset ?? preset];
  const candidate = useMemo(() => storageTemplateCandidates(stored?.preset ?? preset, seedKeys)[0], [stored?.preset, preset, seedKeys]);
  const lineOptions = (candidate ? templates.get(candidate.main) : undefined)?.lineOptions;

  // ── the run step ──
  const choices = useMemo(() => (scene && runExists ? storageRunChoices(scene, templates, runId!) : null), [scene, templates, runId, runExists]);
  const fitsCeiling = useMemo(() => (scene && room && runExists ? runFitsCeiling(scene, room, templates, runId!) : false), [scene, room, templates, runId, runExists]);
  const apply = (patch: StorageRunPatch) => {
    if (!runId) return;
    const r = setStorageRun(runId, patch);
    if (!r.ok) setNote(kitchenRefusalText(t, r.refusal));
    else setNote(r.lookSkipped ? t('editor.storage.skipped', { count: r.lookSkipped }) : '');
  };
  const optionLabel = (key: string, value: string | number | boolean): ReactNode => {
    if (key === 'topBox') return value === 0 ? t('editor.storage.option.topBox.none') : t('editor.storage.option.topBox.cm', { cm: Math.round(Number(value) / 10) });
    if (key === 'panels') return t('editor.storage.option.panels.n', { count: Number(value) });
    const text = t(`editor.storage.option.${key}.${String(value)}`, { defaultValue: String(value) });
    if (key === 'metal') return <><Dot hex={metalLookOf(String(value)).def.color} />{text}</>;
    if (key === 'glassTint') return <><Dot hex={glassTintLook(String(value)).def.color} />{text}</>;
    return text;
  };
  const optionRow = (key: string, testId: string) => {
    const values = choices?.options[key];
    if (!values || values.length < 2) return null;
    const current = choices!.current[key];
    return (
      <fieldset className={sectionClass} data-testid={testId}>
        <legend className={legendClass}>{t(`editor.storage.row.${key}`)}</legend>
        <ChipRadios<string>
          value={current === undefined ? null : String(current)}
          onChange={(v) => apply({ options: { [key]: values.find((x) => String(x) === v)! } })}
          options={values.map((v) => ({ value: String(v), label: optionLabel(key, v) }))}
        />
      </fieldset>
    );
  };

  const body = () => {
    if (status === 'loading' || status === 'idle') return <p className="text-sm text-ink-700">{t('common.loading')}</p>;
    if (status === 'unavailable') return <p className="text-sm text-warning-700">{t('editor.storage.unavailable')}</p>;
    if (step === 'flow') return <StorageCreateFlow limit={limit} onSave={onSave} onLive={onLive} onCreated={(id, text) => {
        setRunId(id);
        setNote(text);
      }} />;

    // The run step.
    const heights = choices?.height ? sizeChoices(choices.height) : [];
    const heightValue = fitsCeiling ? CEILING : choices?.heightNow != null && heights.some((h) => Math.abs(h - choices.heightNow!) < 1e-6) ? String(choices.heightNow) : null;
    const depths = choices?.depth ? sizeChoices(choices.depth) : [];
    const decor = choices?.options.decor;
    return (
      <div data-testid="storage-run">
        <h3 ref={heading} tabIndex={-1} className="mb-1 text-[15px] font-semibold text-ink-950 outline-none">
          {t(`editor.storage.run.${spec.family}`)}
        </h3>
        {choices?.height && (
          <fieldset className={sectionClass} data-testid="storage-height">
            <legend className={legendClass}>{t('editor.storage.row.height')}</legend>
            <ChipRadios<string>
              value={heightValue}
              onChange={(v) => apply({ height: v === CEILING ? CEILING : Number(v) })}
              options={[...heights.map((h) => ({ value: String(h), label: `${cmOf(h)} cm` })), { value: CEILING, label: t('editor.storage.ceiling') }]}
            />
            {choices.heightNow != null && <p className="mt-1 text-xs text-ink-700">{t('editor.storage.heightNow', { cm: cmOf(choices.heightNow) })}</p>}
          </fieldset>
        )}
        {depths.length > 1 && (
          <fieldset className={sectionClass} data-testid="storage-depth">
            <legend className={legendClass}>{t('editor.storage.row.depth')}</legend>
            <ChipRadios<string>
              value={choices?.depthNow != null && depths.some((d) => Math.abs(d - choices.depthNow!) < 1e-6) ? String(choices.depthNow) : null}
              onChange={(v) => apply({ depth: Number(v) })}
              options={depths.map((d) => ({ value: String(d), label: `${cmOf(d)} cm` }))}
            />
          </fieldset>
        )}
        {optionRow('frontStyle', 'storage-front-style')}
        {optionRow('topBox', 'storage-top-box')}
        {optionRow('panels', 'storage-panels')}
        {optionRow('metal', 'storage-metal')}
        {optionRow('glassTint', 'storage-glass')}
        {decor && decor.includes('none') && (
          <div className={sectionClass}>
            <Toggle
              label={t('editor.storage.row.decor')}
              checked={choices?.current.decor !== 'none'}
              onChange={(v) => apply({ options: { decor: v ? 'auto' : 'none' } })}
              testId="storage-decor"
            />
          </div>
        )}
        {lineOptions && (
          <fieldset className={sectionClass} data-testid="storage-look-rows">
            <legend className={legendClass}>{t('editor.kitchen.look.title')}</legend>
            <div className="space-y-2">
              {STORAGE_LOOK_KINDS.filter((kind) => lineOptions[kind].some((o) => !o.hidden)).map((kind) => (
                <KitchenLookRow key={kind} target={{ kind, scope: 'run', runId: runId!, tool: 'storage' }} />
              ))}
            </div>
          </fieldset>
        )}
        <KitchenModuleList only="storage" />
        <h3 className={cn(legendClass, 'mt-3')}>{t('editor.kitchen.palette.title')}</h3>
        <KitchenAddModule />
        {anyOpen && (
          <button type="button" data-testid="storage-close-all" onClick={() => useStorageView.getState().closeAll()} className={cn('mt-3 h-11 w-full rounded-full border border-ink-200 text-sm font-medium', PRESS)}>
            {t('editor.storage.closeAll')}
          </button>
        )}
        <div className="mt-3 flex gap-2">
          <button
            type="button"
            className={cn('h-11 flex-1 rounded-full border border-ink-200 text-sm font-medium', PRESS)}
            onClick={() => {
              setRunId(null);
              setDraft({ preset, picks: [] });
              setStep(1);
            }}
          >
            {t('editor.storage.newRun')}
          </button>
          <button type="button" className={cn('h-11 flex-1 rounded-full bg-ink-950 text-sm font-semibold text-ink-50', PRESS_DARK)} onClick={onClose}>
            {t('common.close')}
          </button>
        </div>
      </div>
    );
  };

  const live = status !== 'ready' ? (status === 'unavailable' ? t('editor.storage.unavailable') : '') : step === 'flow' ? flowLive : note;
  return (
    <Sheet title={t('editor.storage.title')} onClose={onClose} modal={false} testId="storage-sheet">
      <p role="status" aria-live="polite" className="sr-only" data-testid="storage-live">
        {live}
      </p>
      {step === 'run' && note && <p className="mb-2 text-[13px] text-warning-700" data-testid="storage-note">{note}</p>}
      {body()}
    </Sheet>
  );
}
