/**
 * CV3-09m (09m1) — the storage tool's creation flow: four steps under a step indicator, one sticky primary button.
 *   1 Duvar (the plan picker)  ·  2 Tür ve ölçü (type cards, height with "Tavana kadar" as the default when it fits)  ·
 *   3 İç düzen (picture cards: the interior preset every bay of every bölüm gets)  ·  4 Görünüm (the three finish pickers, the
 *   summary) and "Oluştur" (`createStorage`: one undo step, the chosen interior included).
 * The draft (`storageDraft`) is what the 3D ghost and every summary read; the step lives in the tool state (`storage.store`). This file
 * holds the view only: every scene write is `createStorage`. Owner decisions (spec §12): a module is a "bölüm", the height defaults to
 * "Tavana kadar" when it fits, and step 3 has no skip: a default card is preselected and "Devam" moves on.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CEILING_FIT_GAP, kitchenChain, type StoragePlanWarning } from '@keyif/scene-engine';
import type { KitchenRunWallRef } from '@keyif/scene-schema';
import { cn } from '../lib/cn';
import { useEditorStore } from './editor.store';
import { kitchenRefusalText, planRefusal, type RunRefusal } from './kitchen';
import { ChipRadios, PRESS, PRESS_DARK, PRESS_ON } from './KitchenControls';
import { KitchenLookRow } from './KitchenLookRow';
import { PlansLink } from './KitchenSheet';
import { KitchenPlanPicker, wallRefKey } from './KitchenPlanPicker';
import { selectSteadyScene } from './kitchenPreview';
import {
  applyCreationPreset,
  availablePresets,
  creationPresetsFor,
  DEFAULT_SPAN_ALIGN,
  DEFAULT_SPAN_WIDTH,
  engineSpan,
  nearestWidth,
  sizeChoices,
  spanCounts,
  spanWidths,
  type StorageSpanChoice,
  STORAGE_LOOK_KINDS,
  STORAGE_PRESETS,
  storageTemplateCandidates,
  type CreationPreset,
  type StorageDraft,
  type StoragePresetKey,
} from './storage';
import { interiorViewOf } from './storageInterior';
import { StoragePresetCards, type PresetPicture } from './StoragePresetCards';
import { selectStoragePreview } from './storagePreview';
import { STORAGE_STEPS, type StorageStep } from './storage.store';
import { StorageStepper } from './StorageStepper';
import { StorageTypeCards } from './StorageTypeCards';
import { StorageWidthPicker } from './StorageWidthPicker';

const sectionClass = 'mt-4 first:mt-0';
const legendClass = 'mb-1.5 text-[13px] font-semibold text-ink-950';
const headingClass = 'mb-1 text-[15px] font-semibold text-ink-950 outline-none';
const cmOf = (m: number) => Math.round(m * 100);
const CEILING = 'ceiling';
const EPS = 1e-6;

const warningKey = (w: StoragePlanWarning) => `editor.storage.warning.${w.code}`;

export function StorageCreateFlow({ limit, onSave, onLive, onCreated }: { limit: number | null; onSave?: () => Promise<void>; onLive: (text: string) => void; onCreated: (runId: string | null, note: string) => void }) {
  const { t, i18n } = useTranslation();
  const tool = useEditorStore((s) => s.storageTool);
  const seedKeys = useEditorStore((s) => s.storageCatalog.seedKeys);
  const templates = useEditorStore((s) => s.templates);
  const room = useEditorStore((s) => s.room);
  const scene = useEditorStore(selectSteadyScene);
  const stored = useEditorStore((s) => s.storageDraft);
  const setDraft = useEditorStore((s) => s.setStorageDraft);
  const setStep = useEditorStore((s) => s.setStorageStep);
  const createStorage = useEditorStore((s) => s.createStorage);
  const previewStorage = useEditorStore((s) => s.previewStorage);
  const preview = useEditorStore(selectStoragePreview);

  const preset: StoragePresetKey = tool?.preset ?? 'wardrobe-hinged';
  const draft: StorageDraft = stored ?? { preset, picks: [] };
  const spec = STORAGE_PRESETS[draft.preset];
  // A step beyond the first needs a wall: an undone creation (or a cleared draft) falls back to it.
  const step: StorageStep = draft.picks.length ? (tool?.step ?? 1) : 1;
  const [refusal, setRefusal] = useState<RunRefusal | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const mounted = useRef(false);
  useEffect(() => {
    if (!mounted.current) {
      mounted.current = true;
      return;
    }
    heading.current?.focus();
  }, [step]);

  const candidate = useMemo(() => storageTemplateCandidates(draft.preset, seedKeys)[0], [draft.preset, seedKeys]);
  const mainEntry = candidate ? templates.get(candidate.main) : undefined;
  const lineOptions = mainEntry?.lineOptions;
  const heightRange = mainEntry?.revisions.get(mainEntry.currentRev)?.params.height;
  const available = useMemo(() => new Set(availablePresets(seedKeys)), [seedKeys]);

  // The draft the planner sees carries the shown look and a height, so the rows are what gets built. The height defaults to "Tavana kadar"
  // when it fits (the ceiling is within the template's range and the plan has no `ceilingLow` / `nothingFits` warning), else the template's
  // standard height (owner decision 2); it is decided once a wall is picked and again after a type change (which clears it).
  const firstVisible = (kind: (typeof STORAGE_LOOK_KINDS)[number]) => lineOptions?.[kind].find((o) => !o.hidden)?.id;
  useEffect(() => {
    if (!lineOptions || !stored || !heightRange) return;
    const look = Object.fromEntries(STORAGE_LOOK_KINDS.map((k) => [k, stored.look?.[k] ?? firstVisible(k)]).filter(([, v]) => v !== undefined));
    let height = stored.height;
    if (height === undefined && stored.picks.length) {
      const standard = heightRange.standard ?? [];
      height = standard.includes(2.4) ? 2.4 : (standard[0] ?? heightRange.min);
      if (room && room.ceilingHeight <= heightRange.max + CEILING_FIT_GAP + EPS) {
        const plan = previewStorage({ ...stored, height: CEILING });
        const fits = !('refused' in plan) && plan.members.some((m) => m.role === 'main') && !plan.warnings.some((w) => w.code === 'ceilingLow' || w.code === 'nothingFits');
        if (fits) height = CEILING;
      }
    }
    // CV3-09w: a new run does not fill the whole wall by default: the family's standard width, snapped to what can be built and clamped to the wall
    // ("Tüm duvar" when the wall is no wider than that). Decided once per wall pick (and again after a type change, which clears it); two or three walls fill.
    let span = stored.span;
    if (!span && stored.picks.length === 1) {
      const base: StorageDraft = { ...stored, ...(height !== undefined ? { height } : {}) };
      const whole = previewStorage(base);
      if (!('refused' in whole) && whole.free !== undefined) {
        const want = DEFAULT_SPAN_WIDTH[stored.preset];
        const widths = spanWidths(stored.preset, templates, seedKeys, whole.free).filter((w) => w <= want + EPS);
        const chosen = widths.at(-1);
        const fill = { width: 'wall' as const, align: DEFAULT_SPAN_ALIGN };
        span = chosen === undefined || whole.free <= want + 0.005 ? fill : { width: chosen, align: DEFAULT_SPAN_ALIGN };
        if (span.width !== 'wall' && 'refused' in previewStorage({ ...base, span })) span = fill;
      }
    }
    if (stored.height !== height || stored.span !== span || STORAGE_LOOK_KINDS.some((k) => stored.look?.[k] !== look[k]))
      setDraft({ ...stored, ...(height !== undefined ? { height } : {}), ...(span ? { span } : {}), look });
  }, [lineOptions, heightRange, stored]); // eslint-disable-line react-hooks/exhaustive-deps

  const update = (patch: Partial<StorageDraft>) => {
    setRefusal(null);
    setDraft({ ...draft, ...patch });
  };
  const toggle = (ref: KitchenRunWallRef) => {
    const key = wallRefKey(ref);
    // A new wall pick decides the width again (the wall's length differs).
    update({ picks: draft.picks.some((p) => wallRefKey(p) === key) ? draft.picks.filter((p) => wallRefKey(p) !== key) : [...draft.picks, ref], span: undefined });
  };
  const chain = useMemo(() => (room && draft.picks.length ? kitchenChain(room, draft.picks, scene ?? undefined, templates) : null), [room, scene, templates, draft.picks]);
  const chainOk = !!chain && !('refused' in chain);
  const chainRefusal = chain && 'refused' in chain ? planRefusal(chain) : null;
  const plan = preview?.plan ?? null;
  const single = draft.picks.length === 1;
  const wholePlan = useMemo(
    () => (step === 2 && single && stored ? previewStorage({ ...stored, span: undefined }) : null),
    [step, single, stored?.preset, stored?.picks, stored?.height, stored?.look, scene, templates, previewStorage], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const free = wholePlan && !('refused' in wholePlan) ? (wholePlan.free ?? null) : null;
  const widths = useMemo(() => (free ? spanWidths(draft.preset, templates, seedKeys, free) : []), [free, draft.preset, templates, seedKeys]);
  const standardWidth = useMemo(() => nearestWidth(widths.filter((w) => w <= DEFAULT_SPAN_WIDTH[draft.preset] + EPS), DEFAULT_SPAN_WIDTH[draft.preset]) ?? nearestWidth(widths, DEFAULT_SPAN_WIDTH[draft.preset]), [widths, draft.preset]);
  const planned = plan && !('refused' in plan) ? plan : null;
  // Bölüm counts of the chosen width (a count the new width cannot build is dropped when the width changes).
  const chosenWidth = engineSpan(draft)?.width;
  const counts = useMemo(() => (chosenWidth !== undefined ? spanCounts(draft.preset, templates, seedKeys, chosenWidth) : []), [chosenWidth, draft.preset, templates, seedKeys]);
  const onSpan = (next: StorageSpanChoice) => {
    const { count, ...rest } = next;
    const keep = count !== undefined && next.width !== 'wall' && spanCounts(draft.preset, templates, seedKeys, next.width).some((c) => c.count === count);
    update({ span: keep ? { ...rest, count } : rest });
  };
  const go = (n: StorageStep) => {
    setRefusal(null);
    setStep(n);
  };
  const create = () => {
    const r = createStorage(draft, limit);
    if (r.ok) {
      onCreated(r.ids?.[0] ?? null, r.presetSkipped ? t('editor.storage.flow.presetSkipped', { count: r.presetSkipped }) : '');
      setDraft(null);
      setStep(1);
      setRefusal(null);
    } else setRefusal(r.refusal);
  };

  // ── what steps 2-4 say about the plan ──
  const fmtM = (m: number) => m.toLocaleString(i18n.language.startsWith('tr') ? 'tr-TR' : 'en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const wallM = chainOk ? chain.walls.reduce((sum, w) => sum + w.length, 0) : 0;
  const mains = planned?.members.filter((m) => m.role === 'main') ?? [];
  const sections = planned?.members.filter((m) => m.role !== 'filler').length ?? 0;
  // "Tavana kadar" on a tall ceiling adds a top box (the engine's fit); the summary says so instead of leaving it a surprise.
  const topBoxMm = draft.height === CEILING ? Math.max(0, ...mains.map((m) => (typeof m.config.options.topBox === 'number' ? m.config.options.topBox : 0))) : 0;
  // The width the plan builds (a chosen width, else the walls' length) and the wall's free width: the width section's lines.
  const builtM = planned ? planned.members.reduce((sum, m) => sum + m.config.width, 0) : 0;
  const chosenSpan = !!engineSpan(draft);
  const shownM = chosenSpan && planned ? builtM : wallM;
  const heightCm = mains.length ? cmOf(Math.max(...mains.map((m) => m.config.height))) : null;

  // Step 3's cards draw the module the plan built, without the chosen preset (the plan the ghost shows carries it).
  const cards = useMemo(() => {
    if (step !== 3 || !stored) return null;
    const bare = previewStorage({ ...stored, interiorPreset: undefined });
    if ('refused' in bare) return null;
    const entryOf = (id: string) => templates.get(id);
    const list = creationPresetsFor(spec.family, bare.members, templates);
    const sample = bare.members.find((m) => m.role === 'main' && entryOf(m.productId) && interiorViewOf(m.config, entryOf(m.productId)!));
    const pictures: Record<string, PresetPicture> = {};
    const skipped: Record<string, number> = {};
    for (const p of list) skipped[p] = applyCreationPreset(bare.members, templates, p).skipped;
    if (sample) {
      const entry = entryOf(sample.productId)!;
      for (const p of list) {
        const built = applyCreationPreset([sample], templates, p);
        pictures[p] = { view: built.skipped ? null : interiorViewOf(built.members[0]!.config, entry), width: sample.config.width, height: sample.config.height };
      }
    }
    return { list, pictures, skipped };
  }, [step, stored, previewStorage, templates, spec.family]);
  const interiorName = (p: CreationPreset) => t(`editor.storage.flow.preset.${p === 'standard' ? `standard.${spec.family === 'wardrobe' ? 'wardrobe' : 'other'}` : p}.name`);

  const live =
    step === 1
      ? [chainOk ? t(`editor.storage.shape.${chain.shape}`) : '', chainRefusal ? kitchenRefusalText(t, chainRefusal) : ''].filter(Boolean).join('. ')
      : refusal
        ? kitchenRefusalText(t, refusal)
        : '';
  useEffect(() => onLive(live), [live, onLive]);

  const body = () => {
    if (step === 1)
      return (
        <div>
          <h3 ref={heading} tabIndex={-1} className={headingClass}>
            {t('editor.storage.flow.wallTitle')}
          </h3>
          <p className="mb-2 text-[13px] text-ink-700">{t(`editor.storage.pick.hint.${spec.family}`)}</p>
          <KitchenPlanPicker picks={draft.picks} onToggle={toggle} compact />
          <p className="mt-2 text-[13px] font-medium" data-testid="storage-shape">
            {chainOk ? t(`editor.storage.shape.${chain.shape}`) : ''}
          </p>
          {chainRefusal && <p className="mt-1 text-xs text-warning-700">{kitchenRefusalText(t, chainRefusal)}</p>}
        </div>
      );

    if (step === 2) {
      const heights = heightRange ? sizeChoices(heightRange) : [];
      return (
        <div>
          <h3 ref={heading} tabIndex={-1} className={headingClass}>
            {t(`editor.storage.step.setup.${spec.family}`)}
          </h3>
          {spec.family === 'wardrobe' && (
            <fieldset className={sectionClass}>
              <legend className={legendClass}>{t('editor.storage.row.type')}</legend>
              <StorageTypeCards value={draft.preset} available={available} onChange={(p) => update({ preset: p, height: undefined, interiorPreset: undefined, span: undefined })} />
            </fieldset>
          )}
          <fieldset className={sectionClass} data-testid="storage-height">
            <legend className={legendClass}>{t('editor.storage.row.height')}</legend>
            <ChipRadios<string>
              value={draft.height === undefined ? null : draft.height === CEILING ? CEILING : String(draft.height)}
              onChange={(v) => update({ height: v === CEILING ? CEILING : Number(v) })}
              options={[{ value: CEILING, label: t('editor.storage.ceiling') }, ...heights.map((h) => ({ value: String(h), label: `${cmOf(h)} cm` }))]}
            />
            {heightCm !== null && (
              <p className="mt-1 text-xs text-ink-700" data-testid="storage-height-now">
                {t('editor.storage.flow.heightResolved', { cm: heightCm })}
              </p>
            )}
          </fieldset>
          <StorageWidthPicker
            multi={draft.picks.length > 1}
            span={draft.span}
            widths={widths}
            free={free}
            built={planned ? builtM : null}
            standard={standardWidth}
            counts={counts}
            count={planned ? planned.members.filter((m) => m.role === 'main').length : null}
            onChange={onSpan}
          />
          <section className={cn(sectionClass, 'rounded-xl bg-white p-3 ring-1 ring-ink-200')} data-testid="storage-summary" aria-label={t('editor.kitchen.summary.title')}>
            {plan && 'refused' in plan ? (
              <p className="text-[13px] text-warning-700">{kitchenRefusalText(t, planRefusal(plan))}</p>
            ) : planned ? (
              <>
                <p className="text-[13px]" data-testid="storage-fit">
                  {t(chosenSpan ? 'editor.storage.flow.fitSpan' : 'editor.storage.flow.fit', { m: fmtM(shownM), count: sections })}
                </p>
                <ul className="mt-1 list-disc space-y-0.5 pl-4 text-[13px] text-ink-700 empty:hidden" data-testid="storage-warnings">
                  {planned.warnings.map((w, k) => (
                    <li key={k}>{t(warningKey(w))}</li>
                  ))}
                </ul>
              </>
            ) : (
              <p className="text-[13px] text-ink-700">{t('common.loading')}</p>
            )}
          </section>
        </div>
      );
    }

    if (step === 3) {
      const chosen: CreationPreset = draft.interiorPreset ?? 'standard';
      return (
        <div>
          <h3 ref={heading} tabIndex={-1} className={headingClass}>
            {t('editor.storage.flow.interiorTitle')}
          </h3>
          {cards ? (
            <>
              <div className="mt-2">
                <StoragePresetCards family={spec.family} value={chosen} presets={cards.list} pictures={cards.pictures} onChange={(p) => update({ interiorPreset: p })} />
              </div>
              {!!cards.skipped[chosen] && (
                <p className="mt-2 text-[13px] text-warning-700" data-testid="storage-preset-skipped">
                  {t('editor.storage.flow.presetSkippedAhead', { count: cards.skipped[chosen] })}
                </p>
              )}
              {cards.list.length === 1 && <p className="mt-2 text-[13px] text-ink-700">{t('editor.storage.flow.interiorFixed')}</p>}
            </>
          ) : (
            <p className="text-[13px] text-ink-700">{t('common.loading')}</p>
          )}
          <p className="mt-3 text-[13px] text-ink-700" data-testid="storage-interior-later">
            {t('editor.storage.flow.interiorLater')}
          </p>
        </div>
      );
    }

    const runLabel = t(`editor.storage.run.${spec.family}`);
    const kind = spec.family === 'wardrobe' ? `${t(`editor.storage.type.${draft.preset}`)} ${runLabel.toLocaleLowerCase(i18n.language)}` : runLabel;
    return (
      <div>
        <h3 ref={heading} tabIndex={-1} className={headingClass}>
          {t('editor.storage.flow.lookTitle')}
        </h3>
        {lineOptions && (
          <div className="space-y-2" data-testid="storage-look-rows">
            {STORAGE_LOOK_KINDS.filter((k) => lineOptions[k].some((o) => !o.hidden)).map((k) => (
              <KitchenLookRow key={k} target={{ kind: k, scope: 'run', draft: true, tool: 'storage' }} />
            ))}
          </div>
        )}
        <section className={cn(sectionClass, 'rounded-xl bg-white p-3 ring-1 ring-ink-200')} data-testid="storage-summary" aria-label={t('editor.kitchen.summary.title')}>
          {plan && 'refused' in plan ? (
            <p className="text-[13px] text-warning-700">{kitchenRefusalText(t, planRefusal(plan))}</p>
          ) : planned ? (
            <>
              <p className="text-[13px] font-medium" data-testid="storage-summary-line">
                {t('editor.storage.flow.summary', { type: kind, m: fmtM(shownM), cm: heightCm ?? '', interior: interiorName(draft.interiorPreset ?? 'standard') })}
              </p>
              {topBoxMm > 0 && (
                <p className="mt-1 text-[13px] text-ink-700" data-testid="storage-topbox-note">
                  {t('editor.storage.flow.topBoxAdded', { cm: Math.round(topBoxMm / 10) })}
                </p>
              )}
              <ul className="mt-1 list-disc space-y-0.5 pl-4 text-[13px] text-ink-700 empty:hidden" data-testid="storage-warnings">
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
      </div>
    );
  };

  const last = step === STORAGE_STEPS.length;
  const primaryDisabled = step === 1 ? !chainOk : !planned;
  return (
    <div data-testid="storage-flow" data-step={step}>
      <StorageStepper step={step} onStep={go} />
      {body()}
      {/* One filled primary button, always in view: the footer sticks to the bottom of the sheet's scroller and covers its padding. */}
      <div
        className="sticky bottom-[calc(-1.25rem-env(safe-area-inset-bottom))] z-10 -mx-5 -mb-[calc(1.25rem+env(safe-area-inset-bottom))] mt-4 flex gap-2 border-t border-ink-200 bg-ink-50 px-5 pb-[calc(0.75rem+env(safe-area-inset-bottom))] pt-3 md:-bottom-5 md:-mb-5 md:pb-5"
        data-testid="storage-footer"
      >
        {step > 1 && (
          <button type="button" data-testid="storage-back" className={cn('h-11 flex-1 rounded-full border border-ink-200 text-sm font-medium', PRESS)} onClick={() => go((step - 1) as StorageStep)}>
            {t('catalog.back')}
          </button>
        )}
        {last ? (
          <button
            type="button"
            data-testid="storage-create"
            disabled={primaryDisabled}
            onClick={create}
            className={cn('h-11 flex-[2] rounded-full bg-emerald-600 text-sm font-semibold text-white disabled:opacity-40', PRESS_ON, 'active:bg-emerald-700')}
          >
            {t('editor.kitchen.create')}
          </button>
        ) : (
          <button
            type="button"
            data-testid="storage-next"
            disabled={primaryDisabled}
            onClick={() => go((step + 1) as StorageStep)}
            className={cn('h-11 flex-[2] rounded-full bg-ink-950 text-sm font-semibold text-ink-50 disabled:opacity-40', PRESS_DARK)}
          >
            {t('editor.kitchen.next')}
          </button>
        )}
      </div>
    </div>
  );
}
