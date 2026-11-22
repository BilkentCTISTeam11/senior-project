/**
 * CV3-09 §7.2 (09h) — the storage tool's sheet, on the kitchen shell (a non-modal sheet; the 3D view stays usable). Three steps:
 * pick the walls on the plan (`KitchenPlanPicker`), set up the preset (wardrobe type, height with "Tavana kadar", the look) with the
 * planner's live summary and the 3D ghost, then "Oluştur" (one undo step) which lands on the run sheet: height and "Tavana kadar",
 * depth, front style, top box, panel count, metal, glass tint and decor for the whole run, the three finish pickers (`KitchenLookRow`
 * with the storage target), the modules (list, "Modül ekle") and "Hepsini kapat". Every scene write is a run action of the kitchen
 * channel (`createStorage`, `setStorageRun`, `setLook`, `insertModule`...); this file holds the view only. The module sheet and the
 * interior editor are 09i; prices are 09j.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { kitchenChain, type StoragePlanWarning } from '@keyif/scene-engine';
import type { KitchenRunWallRef } from '@keyif/scene-schema';
import { useMe } from '../auth/auth.api';
import { cn } from '../lib/cn';
import { glassTintLook, metalLookOf } from './materials';
import { useEditorStore } from './editor.store';
import { kitchenRefusalText, planRefusal, STORAGE_LINE_SLUG, type RunRefusal } from './kitchen';
import { ChipRadios, PRESS, PRESS_DARK, PRESS_ON, Toggle } from './KitchenControls';
import { KitchenLookRow } from './KitchenLookRow';
import { KitchenModuleList } from './KitchenModuleList';
import { PlansLink } from './KitchenSheet';
import { KitchenPlanPicker, wallRefKey } from './KitchenPlanPicker';
import { KitchenAddModule } from './KitchenTargetList';
import { selectSteadyScene } from './kitchenPreview';
import { Sheet } from './sheets/Sheet';
import {
  runFitsCeiling,
  sizeChoices,
  STORAGE_LOOK_KINDS,
  STORAGE_PRESETS,
  storageRunChoices,
  storageTemplateCandidates,
  WARDROBE_PRESETS,
  availablePresets,
  type StorageDraft,
  type StoragePresetKey,
  type StorageRunPatch,
} from './storage';
import { selectStoragePreview } from './storagePreview';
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

const warningKey = (w: StoragePlanWarning) => `editor.storage.warning.${w.code}`;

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
  const createStorage = useEditorStore((s) => s.createStorage);
  const setStorageRun = useEditorStore((s) => s.setStorageRun);
  const preview = useEditorStore(selectStoragePreview);
  const me = useMe();
  const limit = me.data?.entitlements.placementsPerDesign.limit ?? null;
  const anyOpen = useStorageView((s) => s.order.length > 0);

  const preset: StoragePresetKey = tool?.preset ?? 'wardrobe-hinged';
  const runId = tool?.runId ?? null;
  const runExists = !!runId && !!scene?.kitchenRuns?.some((r) => r.id === runId);
  const [wanted, setStep] = useState<'pick' | 'setup'>(stored?.picks.length ? 'setup' : 'pick');
  // The run step is derived: a run the tool is on (created here or picked from the hub); undo of its creation falls back to the walls.
  const step: 'pick' | 'setup' | 'run' = runExists ? 'run' : wanted === 'setup' && stored?.picks.length ? 'setup' : 'pick';
  const [refusal, setRefusal] = useState<RunRefusal | null>(null);
  const [note, setNote] = useState('');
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

  const draft: StorageDraft = stored ?? { preset, picks: [] };
  const spec = STORAGE_PRESETS[draft.preset];
  const candidate = useMemo(() => storageTemplateCandidates(draft.preset, seedKeys)[0], [draft.preset, seedKeys]);
  const mainEntry = candidate ? templates.get(candidate.main) : undefined;
  const lineOptions = mainEntry?.lineOptions;
  const heightRange = mainEntry?.revisions.get(mainEntry.currentRev)?.params.height;
  const available = useMemo(() => new Set(availablePresets(seedKeys)), [seedKeys]);

  // The draft the planner sees carries the shown look and height, so the rows are what gets built.
  const firstVisible = (kind: (typeof STORAGE_LOOK_KINDS)[number]) => lineOptions?.[kind].find((o) => !o.hidden)?.id;
  useEffect(() => {
    if (!lineOptions || !stored || !heightRange) return;
    const look = Object.fromEntries(STORAGE_LOOK_KINDS.map((k) => [k, stored.look?.[k] ?? firstVisible(k)]).filter(([, v]) => v !== undefined));
    const standard = heightRange.standard ?? [];
    const height = stored.height ?? (standard.includes(2.4) ? 2.4 : (standard[0] ?? heightRange.min));
    if (stored.height !== height || STORAGE_LOOK_KINDS.some((k) => stored.look?.[k] !== look[k])) setDraft({ ...stored, height, look });
  }, [lineOptions, heightRange, stored]); // eslint-disable-line react-hooks/exhaustive-deps

  const update = (patch: Partial<StorageDraft>) => {
    setRefusal(null);
    setDraft({ ...draft, ...patch });
  };
  const toggle = (ref: KitchenRunWallRef) => {
    const key = wallRefKey(ref);
    update({ picks: draft.picks.some((p) => wallRefKey(p) === key) ? draft.picks.filter((p) => wallRefKey(p) !== key) : [...draft.picks, ref] });
  };
  const chain = useMemo(() => (room && draft.picks.length ? kitchenChain(room, draft.picks, scene ?? undefined, templates) : null), [room, scene, templates, draft.picks]);
  const chainRefusal = chain && 'refused' in chain ? planRefusal(chain) : null;
  const plan = preview?.plan ?? null;
  const planned = plan && !('refused' in plan) ? plan : null;
  const create = () => {
    const r = createStorage(draft, limit);
    if (r.ok) {
      setRunId(r.ids?.[0] ?? null);
      setDraft(null);
      setRefusal(null);
    } else setRefusal(r.refusal);
  };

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

    if (step === 'pick')
      return (
        <div>
          <h3 ref={heading} tabIndex={-1} className="mb-1 text-[15px] font-semibold text-ink-950 outline-none">
            {t('editor.storage.step.pick')}
          </h3>
          <p className="mb-2 text-[13px] text-ink-700">{t(`editor.storage.pick.hint.${spec.family}`)}</p>
          <KitchenPlanPicker picks={draft.picks} onToggle={toggle} />
          <p className="mt-2 text-[13px] font-medium" data-testid="storage-shape">
            {chain && !('refused' in chain) ? t(`editor.storage.shape.${chain.shape}`) : ''}
          </p>
          {chainRefusal && <p className="mt-1 text-xs text-warning-700">{kitchenRefusalText(t, chainRefusal)}</p>}
          <button
            type="button"
            data-testid="storage-next"
            disabled={!chain || 'refused' in chain}
            onClick={() => setStep('setup')}
            className={cn('mt-3 h-11 w-full rounded-full bg-ink-950 text-sm font-semibold text-ink-50 disabled:opacity-40', PRESS_DARK)}
          >
            {t('editor.kitchen.next')}
          </button>
        </div>
      );

    if (step === 'setup') {
      const heights = heightRange ? sizeChoices(heightRange) : [];
      return (
        <div>
          <h3 ref={heading} tabIndex={-1} className="mb-1 text-[15px] font-semibold text-ink-950 outline-none">
            {t(`editor.storage.step.setup.${spec.family}`)}
          </h3>
          {spec.family === 'wardrobe' && (
            <fieldset className={sectionClass} data-testid="storage-type">
              <legend className={legendClass}>{t('editor.storage.row.type')}</legend>
              <ChipRadios<StoragePresetKey>
                value={draft.preset}
                onChange={(p) => update({ preset: p, height: undefined })}
                options={WARDROBE_PRESETS.map((p) => ({ value: p, label: t(`editor.storage.type.${p}`), disabled: available.has(p) ? null : t('editor.customDesign.soon') }))}
              />
            </fieldset>
          )}
          <fieldset className={sectionClass} data-testid="storage-height">
            <legend className={legendClass}>{t('editor.storage.row.height')}</legend>
            <ChipRadios<string>
              value={draft.height === undefined ? null : draft.height === CEILING ? CEILING : String(draft.height)}
              onChange={(v) => update({ height: v === CEILING ? CEILING : Number(v) })}
              options={[...heights.map((h) => ({ value: String(h), label: `${cmOf(h)} cm` })), { value: CEILING, label: t('editor.storage.ceiling') }]}
            />
          </fieldset>
          {lineOptions && (
            <fieldset className={sectionClass}>
              <legend className={legendClass}>{t('editor.kitchen.look.title')}</legend>
              <div className="space-y-2">
                {STORAGE_LOOK_KINDS.filter((kind) => lineOptions[kind].some((o) => !o.hidden)).map((kind) => (
                  <KitchenLookRow key={kind} target={{ kind, scope: 'run', draft: true, tool: 'storage' }} />
                ))}
              </div>
            </fieldset>
          )}
          <section className={cn(sectionClass, 'rounded-xl bg-white p-3 ring-1 ring-ink-200')} aria-labelledby="storage-summary" data-testid="storage-summary">
            <h3 id="storage-summary" className={legendClass}>{t('editor.kitchen.summary.title')}</h3>
            {plan && 'refused' in plan ? (
              <p className="text-[13px] text-warning-700">{kitchenRefusalText(t, planRefusal(plan))}</p>
            ) : planned ? (
              <>
                <p className="text-[13px]">{t('editor.storage.summary.counts', { runs: planned.runs.length, modules: planned.members.length })}</p>
                <ul className="mt-1 list-disc space-y-0.5 pl-4 text-[13px] text-ink-700" data-testid="storage-warnings">
                  {planned.warnings.map((w, k) => (
                    <li key={k}>{t(warningKey(w))}</li>
                  ))}
                </ul>
              </>
            ) : (
              <p className="text-[13px] text-ink-700">{t('common.loading')}</p>
            )}
          </section>
          <div className="mt-2 text-[13px] text-warning-700" data-testid="storage-refusal">
            {refusal ? (
              <>
                {kitchenRefusalText(t, refusal)}
                {refusal.key === 'editor.placementLimit' && (
                  <>
                    {' '}
                    <span>{t('editor.kitchen.quotaHint')}</span> <PlansLink onSave={onSave} />
                  </>
                )}
              </>
            ) : null}
          </div>
          <div className="mt-3 flex gap-2">
            <button type="button" className={cn('h-11 flex-1 rounded-full border border-ink-200 text-sm font-medium', PRESS)} onClick={() => setStep('pick')}>
              {t('catalog.back')}
            </button>
            <button
              type="button"
              data-testid="storage-create"
              disabled={!planned}
              onClick={create}
              className={cn('h-11 flex-[2] rounded-full bg-emerald-600 text-sm font-semibold text-white disabled:opacity-40', PRESS_ON, 'active:bg-emerald-700')}
            >
              {t('editor.kitchen.create')}
            </button>
          </div>
        </div>
      );
    }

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
              setStep('pick');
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

  const live =
    status !== 'ready'
      ? status === 'unavailable'
        ? t('editor.storage.unavailable')
        : ''
      : step === 'pick'
        ? [chain && !('refused' in chain) ? t(`editor.storage.shape.${chain.shape}`) : '', chainRefusal ? kitchenRefusalText(t, chainRefusal) : ''].filter(Boolean).join('. ')
        : step === 'setup'
          ? refusal
            ? kitchenRefusalText(t, refusal)
            : ''
          : note;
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
