/**
 * CV3-09m (09m2) — the wardrobe editor: the run step of the storage sheet, rebuilt with the interior first.
 *   top (sticky)  the bölüm strip ("Tümü" and a mini front per bölüm), the tabs İç düzen · Görünüm · Ölçüler, and, on İç düzen, the pinned
 *                 elevation (the interior editor portals its picture into the slot below the tabs, so it never scrolls away while the
 *                 toolbar under it is used);
 *   tabs          İç düzen: elevation, zone toolbar, ready layouts · Görünüm: finishes, front style, metal and glass colour (only when
 *                 there are such parts), decor · Ölçüler: height and depth for "Tümü", the width of one bölüm, and the rarer options;
 *   footer (sticky) "Kapakları aç", the estimate line, and "Bitti".
 * The scope is the scene's selection: a bölüm of the run selected (by the strip, a tap in 3D or the toolbar's "Ayarla") scopes the editor
 * to it, nothing selected is "Tümü" (an edit goes to every bölüm that takes it, the others are skipped and counted). Every scene write is
 * a run action of the kitchen channel (`setStorageRun`, `setRunInterior`, `setModuleConfig`, `setLook`, ...): nothing is written here.
 */
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { layoutRuns } from '@keyif/scene-engine';
import { cn } from '../lib/cn';
import { useMediaQuery } from '../lib/useMediaQuery';
import { glassTintLook, metalLookOf } from './materials';
import { dimsOf, useEditorStore } from './editor.store';
import { kitchenRefusalText } from './kitchen';
import { ChipRadios, Disclosure, PRESS, PRESS_DARK, Tabs, tabIds, Toggle } from './KitchenControls';
import { KitchenEstimateChip, useFamilyRange } from './KitchenEstimateChip';
import { KitchenLookRow } from './KitchenLookRow';
import { moduleTypesOf, ModulePositionSection, ModuleTypeSection, ModuleWidthSection, useModuleData } from './KitchenModuleSheet';
import { KitchenTargetList } from './KitchenTargetList';
import { selectSteadyScene } from './kitchenPreview';
import { nounOf } from './StorageOpenButton';
import { StorageInteriorEditor } from './StorageInteriorEditor';
import { FrontStylePicture } from './StoragePictures';
import { StorageModuleStrip, type StripMember } from './StorageModuleStrip';
import { runFitsCeiling, sizeChoices, STORAGE_LOOK_KINDS, STORAGE_PRESETS, storageRunChoices, visibleParts, type StorageRunPatch } from './storage';
import { frameCamera } from './kitchenCamera';
import { interiorViewOf, setLed, setRunLed, takesLed } from './storageInterior';
import { runFrameOf, visibleWindowOf } from './storageFrame';
import { STORAGE_TABS, type StorageTab } from './storage.store';
import { isEntryOpen, useStorageView } from './storageView.store';

const sectionClass = 'mt-4 first:mt-0';
const legendClass = 'mb-1.5 text-[13px] font-semibold text-ink-950';
const SECONDARY = 'flex h-11 w-full items-center justify-center rounded-full border border-ink-200 text-sm font-medium';
const cmOf = (m: number) => Math.round(m * 100);
const CEILING = 'ceiling';

/** A colour dot before a chip's text (metal, glass tint): the registry's own colour of the option. */
function Dot({ hex }: { hex: string }) {
  return <span aria-hidden className="mr-2 inline-block size-3.5 rounded-full ring-1 ring-ink-500" style={{ backgroundColor: hex }} />;
}

export interface StorageEditorProps {
  runId: string;
  /** The look rows' options (the line's finishes) of the run's main template, from the sheet. */
  lineOptions: Record<(typeof STORAGE_LOOK_KINDS)[number], { hidden?: boolean }[]> | undefined;
  /** "Bitti" and the sheet's own close. */
  onClose: () => void;
  /** "Yeni dolap": leave this run and start a new one. */
  onNewRun: () => void;
  /** The sheet's visible note line (a refusal, "N bölüm bu değeri almadı"). */
  setNote: (text: string) => void;
  /** The sheet's polite live region. */
  onLive: (text: string) => void;
  /** The heading the sheet focuses when the step changes. */
  headingRef?: React.RefObject<HTMLHeadingElement | null>;
}

export function StorageEditor({ runId, lineOptions, onClose, onNewRun, setNote, onLive, headingRef }: StorageEditorProps) {
  const { t, i18n } = useTranslation();
  const tool = useEditorStore((s) => s.storageTool);
  const setTab = useEditorStore((s) => s.setStorageTab);
  const room = useEditorStore((s) => s.room);
  // The reset writes the scene like every other control here, so it is offered only when the editor can write (not read-only, no AI run in flight).
  const canWrite = useEditorStore((s) => !s.readOnly && s.aiPhase === 'idle');
  const scene = useEditorStore(selectSteadyScene);
  const templates = useEditorStore((s) => s.templates);
  const products = useEditorStore((s) => s.products);
  const selectedId = useEditorStore((s) => s.selectedId);
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const [headH, setHeadH] = useState(0);
  // A phone: the pinned picture, the strip, the tabs and the footer need the tall sheet; the editor opens it (and again when a zone is selected).
  const phone = useMediaQuery('(max-width: 767px)');
  const hasSelection = useEditorStore((s) => s.storageSelection !== null);
  useEffect(() => {
    if (phone) useEditorStore.getState().setSheetSnap('full');
  }, [phone, hasSelection]);
  // Desktop: the picture scrolls with the toolbar, so a tap on an alan would leave its toolbar below the fold; bring the toolbar into view.
  const selectionKey = useEditorStore((s) => (s.storageSelection ? JSON.stringify(s.storageSelection) : null));
  useEffect(() => {
    if (phone || !selectionKey) return;
    const zonePanel = root.current?.querySelector<HTMLElement>('[data-testid="storage-zone-panel"]');
    zonePanel?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
  }, [phone, selectionKey]);
  // The sticky parts and the footer must not cover what is focused or scrolled to (§7.1): the sheet's scroller keeps their heights as scroll padding.
  // The strip and tabs stick everywhere; the picture only on a phone (a desktop sheet is too short to keep a 360 px picture and a toolbar both in view).
  useEffect(() => {
    const scroller = root.current?.closest<HTMLElement>('[data-sheet-content]')?.parentElement;
    const head = root.current?.querySelector<HTMLElement>('[data-testid="storage-sticky"]');
    const pin = root.current?.querySelector<HTMLElement>('[data-testid="storage-pin-slot"]');
    const bottom = root.current?.querySelector<HTMLElement>('[data-testid="storage-footer"]');
    if (!scroller || !head || !pin || !bottom) return;
    const apply = () => {
      setHeadH(head.offsetHeight);
      scroller.style.scrollPaddingTop = `${head.offsetHeight + (phone ? pin.offsetHeight : 0)}px`;
      scroller.style.scrollPaddingBottom = `${bottom.offsetHeight + 8}px`;
    };
    apply();
    if (typeof ResizeObserver === 'undefined') return () => undefined;
    const ro = new ResizeObserver(apply);
    for (const el of [head, pin, bottom]) ro.observe(el);
    return () => {
      ro.disconnect();
      scroller.style.scrollPaddingTop = '';
      scroller.style.scrollPaddingBottom = '';
    };
  }, [phone]);
  const idBase = useId();
  const tab: StorageTab = tool?.tab ?? 'interior';
  const spec = STORAGE_PRESETS[tool?.preset ?? 'wardrobe-hinged'];

  // The run's bölüm in run order, with their interiors for the strip's mini fronts.
  const members = useMemo(() => {
    if (!room || !scene) return [];
    const l = layoutRuns(room, scene, dimsOf(products), templates).runs.get(runId);
    return (l?.members ?? []).map((m) => {
      const entry = templates.get(m.item.productId);
      return { item: m.item, view: m.item.config && entry ? interiorViewOf(m.item.config, entry) : null };
    });
  }, [room, scene, products, templates, runId]);
  // CV3-09m feedback 4: the camera holds the whole wardrobe (or the selected bölüm) from the front in the part of the canvas the sheets leave
  // free, when the editor opens and when the scope, the tab or a picker changes (not on every edit: a resize must not fly the view away).
  const pickerOpen = useEditorStore((s) => s.kitchenPicker !== null);
  const framed = useRef(members);
  useEffect(() => {
    framed.current = members;
  });
  const frameScope = selectedId !== null && members.some((m) => m.item.id === selectedId) ? selectedId : null;
  useEffect(() => {
    // A phone's editor sheet is full height; while a picker is open it steps down so the wardrobe is in view above the picker.
    if (phone && pickerOpen) useEditorStore.getState().setSheetSnap('small');
    const timer = window.setTimeout(() => {
      const canvas = document.querySelector('canvas');
      if (!canvas) return;
      const box = canvas.getBoundingClientRect();
      const covers = ['storage-sheet', 'kitchen-picker-sheet']
        .map((id) => document.querySelector(`[data-testid="${id}"]`)?.getBoundingClientRect())
        .filter((r): r is DOMRect => !!r && r.width > 0)
        .map((r) => ({ left: r.left - box.left, top: r.top - box.top }));
      const items = framed.current.map((m) => m.item).filter((i) => !frameScope || i.id === frameScope);
      const frame = runFrameOf(items);
      if (frame) frameCamera({ ...frame, visible: visibleWindowOf({ width: box.width, height: box.height }, covers, phone) });
    }, 450);
    return () => {
      window.clearTimeout(timer);
      if (phone && pickerOpen) useEditorStore.getState().setSheetSnap('full');
    };
  }, [phone, pickerOpen, frameScope, tab]);
  const strip: StripMember[] = members.map((m) => ({ id: m.item.id, width: m.item.config?.width ?? 1, height: m.item.config?.height ?? 2, view: m.view }));
  const moduleIndex = members.findIndex((m) => m.item.id === selectedId);
  const moduleId = moduleIndex >= 0 ? members[moduleIndex]!.item.id : null;
  const selected = moduleIndex >= 0 ? members[moduleIndex]! : null;
  // "Tümü" draws the first bölüm that carries an interior.
  const reference = selected ?? members.find((m) => m.view) ?? null;

  const choices = useMemo(() => (scene ? storageRunChoices(scene, templates, runId, moduleId ?? undefined) : null), [scene, templates, runId, moduleId]);
  const runChoices = useMemo(() => (scene ? storageRunChoices(scene, templates, runId) : null), [scene, templates, runId]);
  const fitsCeiling = useMemo(() => (scene && room ? runFitsCeiling(scene, room, templates, runId) : false), [scene, room, templates, runId]);
  const parts = useMemo(() => visibleParts(members.filter((m) => !moduleId || m.item.id === moduleId).map((m) => m.item), templates), [members, moduleId, templates]);

  const apply = (patch: StorageRunPatch) => {
    const r = useEditorStore.getState().setStorageRun(runId, patch);
    if (!r.ok) setNote(kitchenRefusalText(t, r.refusal));
    else setNote(r.lookSkipped ? t('editor.storage.skipped', { count: r.lookSkipped }) : '');
  };
  /** A declared option of the run ("Tümü") or of the selected bölüm. */
  const setOption = (key: string, value: string | number | boolean) => {
    if (!moduleId) return apply({ options: { [key]: value } });
    const r = useEditorStore.getState().setModuleConfig(moduleId, { options: { [key]: value } });
    setNote(r.ok ? '' : kitchenRefusalText(t, r.refusal));
  };

  const optionLabel = (key: string, value: string | number | boolean): ReactNode => {
    if (key === 'topBox') return value === 0 ? t('editor.storage.option.topBox.none') : t('editor.storage.option.topBox.cm', { cm: Math.round(Number(value) / 10) });
    if (key === 'panels') return t('editor.storage.option.panels.n', { count: Number(value) });
    const text = t(`editor.storage.option.${key}.${String(value)}`, { defaultValue: String(value) });
    if (key === 'frontStyle') return <><FrontStylePicture style={String(value)} className="mr-2 shrink-0" />{text}</>;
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
          onChange={(v) => setOption(key, values.find((x) => String(x) === v)!)}
          options={values.map((v) => ({ value: String(v), label: optionLabel(key, v) }))}
        />
      </fieldset>
    );
  };

  // ── the summary line under the sheet title: "4,00 m · 260 cm · 4 bölüm" ──
  const wallM = members.reduce((sum, m) => sum + (m.item.config?.width ?? 0), 0);
  const heightCm = runChoices?.heightNow != null ? cmOf(runChoices.heightNow) : null;
  const fmtM = (m: number) => m.toLocaleString(i18n.language.startsWith('tr') ? 'tr-TR' : 'en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  // ── scope: select in the scene (the toolbar and the 3D view follow) ──
  const choose = useCallback((id: string | null) => useEditorStore.getState().select(id), []);

  // The tab panel is labelled by its tab; focus stays on the tab (automatic activation).
  const panel = (value: StorageTab, children: ReactNode) => (
    <div role="tabpanel" id={tabIds(idBase, value).panel} aria-labelledby={tabIds(idBase, value).tab} tabIndex={0} hidden={tab !== value} data-testid={`storage-panel-${value}`} className="mt-3 outline-none">
      {tab === value ? children : null}
    </div>
  );

  const interiorBody = reference?.view ? (
    <StorageInteriorEditor
      id={reference.item.id}
      scope={moduleId ? 'one' : 'all'}
      runId={runId}
      sectionNo={(moduleIndex >= 0 ? moduleIndex : members.indexOf(reference)) + 1}
      pinTo={slot}
      onAnnounce={onLive}
    />
  ) : (
    <p className="text-[13px] text-ink-700" data-testid="storage-no-interior">{t('editor.storage.editor.noInterior')}</p>
  );

  // CV3-09r-6: the priced LED strip option, for the selected bölüm or every bölüm ("Tümü"). A corner bölüm draws no strip and prices
  // none, so it never takes the option: "Tümü" skips it (turning off still clears a stale one) and a selected corner shows no toggle.
  const ledTakers = members.filter((m) => m.view && takesLed(m.view.moduleType));
  const ledOn = moduleId ? selected?.view?.interior.led === true : ledTakers.length > 0 && ledTakers.every((m) => m.view!.interior.led === true);
  const toggleLed = (on: boolean) => {
    const s = useEditorStore.getState();
    if (!moduleId) {
      const r = s.setRunInterior(runId, (v) => setRunLed(v, on));
      setNote(r.ok ? '' : kitchenRefusalText(t, r.refusal));
      return;
    }
    const view = selected?.view;
    const edit = view ? setLed(view.interior, on) : null;
    if (!view || !edit?.ok || edit.interior === view.interior) return;
    const r = s.setModuleConfig(moduleId, { interior: edit.interior });
    setNote(r.ok ? '' : kitchenRefusalText(t, r.refusal));
  };
  const ledRow = reference?.view && canWrite && (moduleId ? takesLed(reference.view.moduleType) : ledTakers.length > 0) ? (
    <div className={sectionClass} data-testid="storage-led">
      <Toggle label={t('editor.storage.row.led')} checked={ledOn} onChange={toggleLed} testId="storage-led-toggle" />
      <p className="text-[12px] text-ink-700">{t('editor.storage.editor.ledHint')}</p>
    </div>
  ) : null;

  // ── Görünüm ──
  // CV3-09m: with one bölüm selected every change here is that bölüm's own look; this brings it back to what the other bölüm share.
  const runLook = useMemo(() => {
    if (!moduleId || !selected?.item.config) return null;
    const others = members.filter((m) => m.item.id !== moduleId && m.item.config).map((m) => m.item.config!);
    if (!others.length) return null;
    const mode = (values: (string | number | boolean | undefined)[]) => {
      const counts = new Map<string, number>();
      for (const v of values) if (v !== undefined) counts.set(String(v), (counts.get(String(v)) ?? 0) + 1);
      const best = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
      return best === undefined ? undefined : values.find((v) => String(v) === best);
    };
    const finishes: Partial<Record<'frontFinish' | 'handle' | 'carcass', string>> = {};
    for (const k of STORAGE_LOOK_KINDS) {
      const v = mode(others.map((c) => c[k]));
      if (typeof v === 'string' && selected.item.config![k] !== undefined) finishes[k] = v;
    }
    const options: Record<string, string | number | boolean> = {};
    for (const k of ['frontStyle', 'metal', 'glassTint']) {
      const v = mode(others.map((c) => c.options[k]));
      if (v !== undefined && k in selected.item.config.options) options[k] = v;
    }
    const differs = STORAGE_LOOK_KINDS.some((k) => finishes[k] !== undefined && finishes[k] !== selected.item.config![k]) || Object.entries(options).some(([k, v]) => selected.item.config!.options[k] !== v);
    return differs ? { finishes, options } : null;
  }, [members, moduleId, selected]);
  const resetLook = () => {
    if (!moduleId || !runLook) return;
    const r = useEditorStore.getState().setModuleConfig(moduleId, { ...runLook.finishes, options: runLook.options });
    if (r.ok) {
      setNote('');
      onLive(t('editor.storage.editor.lookResetDone', { n: moduleIndex + 1 }));
    } else setNote(kitchenRefusalText(t, r.refusal));
  };
  const lookBody = (
    <div data-testid="storage-look">
      <p className="mb-2 text-[13px] font-medium text-ink-950" data-testid="storage-look-scope">
        {moduleId ? t('editor.storage.editor.lookOneScope', { n: moduleIndex + 1 }) : t('editor.storage.editor.lookAllScope')}
      </p>
      {runLook && canWrite && (
        <button type="button" className={cn('mb-3 h-11 w-full rounded-full border border-ink-200 px-3 text-[13px] font-medium', PRESS)} onClick={resetLook} data-testid="storage-look-reset">
          {t('editor.storage.editor.lookReset')}
        </button>
      )}
      {lineOptions && (
        <fieldset className={sectionClass} data-testid="storage-look-rows">
          <legend className={legendClass}>{t('editor.storage.flow.lookTitle')}</legend>
          <div className="space-y-2">
            {STORAGE_LOOK_KINDS.filter((kind) => lineOptions[kind]?.some((o) => !o.hidden)).map((kind) => (
              <KitchenLookRow key={kind} target={moduleId ? { kind, scope: 'module', runId, moduleId, tool: 'storage' } : { kind, scope: 'run', runId, tool: 'storage' }} />
            ))}
          </div>
        </fieldset>
      )}
      {optionRow('frontStyle', 'storage-front-style')}
      {parts.metal && optionRow('metal', 'storage-metal')}
      {parts.glass && optionRow('glassTint', 'storage-glass')}
      {choices?.options.decor?.includes('none') && (
        <Disclosure reveal title={t('editor.storage.editor.more')} testId="storage-look-more">
          <Toggle label={t('editor.storage.row.decor')} checked={choices.current.decor !== 'none'} onChange={(v) => setOption('decor', v ? 'auto' : 'none')} testId="storage-decor" />
        </Disclosure>
      )}
    </div>
  );

  // ── Ölçüler ──
  const heights = runChoices?.height ? sizeChoices(runChoices.height) : [];
  const heightValue = fitsCeiling ? CEILING : runChoices?.heightNow != null && heights.some((h) => Math.abs(h - runChoices.heightNow!) < 1e-6) ? String(runChoices.heightNow) : null;
  const depths = runChoices?.depth ? sizeChoices(runChoices.depth) : [];
  const box = typeof runChoices?.current.topBox === 'number' ? runChoices.current.topBox : 0;
  const sizeBody = (
    <div data-testid="storage-size">
      {moduleId ? (
        <>
          <StorageSizeOne id={moduleId} setNote={(n) => setNote(n ?? '')} />
          {/* The pointer to "Tümü" is for a single bölüm; on "Tümü" itself it would send the user where they already are. */}
          <p className="mt-3 text-xs text-ink-700" data-testid="storage-size-all-hint">{t('editor.storage.editor.sizeAllHint')}</p>
        </>
      ) : (
        <>
          {runChoices?.height && (
            <fieldset className={sectionClass} data-testid="storage-height">
              <legend className={legendClass}>{t('editor.storage.row.height')}</legend>
              <ChipRadios<string>
                value={heightValue}
                onChange={(v) => apply({ height: v === CEILING ? CEILING : Number(v) })}
                options={[{ value: CEILING, label: t('editor.storage.ceiling') }, ...heights.map((h) => ({ value: String(h), label: `${cmOf(h)} cm` }))]}
              />
              {runChoices.heightNow != null && (
                <p className="mt-1 text-xs text-ink-700">
                  {box > 0 ? t('editor.storage.editor.heightNowBox', { cm: cmOf(runChoices.heightNow), box: Math.round(box / 10) }) : t('editor.storage.heightNow', { cm: cmOf(runChoices.heightNow) })}
                </p>
              )}
            </fieldset>
          )}
          {depths.length > 1 && (
            <fieldset className={sectionClass} data-testid="storage-depth">
              <legend className={legendClass}>{t('editor.storage.row.depth')}</legend>
              <ChipRadios<string>
                value={runChoices?.depthNow != null && depths.some((d) => Math.abs(d - runChoices.depthNow!) < 1e-6) ? String(runChoices.depthNow) : null}
                onChange={(v) => apply({ depth: Number(v) })}
                options={depths.map((d) => ({ value: String(d), label: `${cmOf(d)} cm` }))}
              />
            </fieldset>
          )}
          {(optionRow('topBox', 'storage-top-box') || optionRow('panels', 'storage-panels')) && (
            <Disclosure reveal title={t('editor.storage.editor.more')} testId="storage-size-more">
              {optionRow('topBox', 'storage-top-box')}
              {optionRow('panels', 'storage-panels')}
            </Disclosure>
          )}
        </>
      )}
      <div className="mt-4 space-y-2">
        <KitchenTargetList />
        <button
          type="button"
          data-testid="kitchen-add-module"
          onClick={() => useEditorStore.getState().openKitchenModulePicker(true)}
          className={cn(SECONDARY, PRESS)}
        >
          {t('editor.storage.editor.addSection')}
        </button>
        {moduleId && (
          <button type="button" data-testid="storage-remove-section" onClick={() => useEditorStore.getState().requestRemoveItem(moduleId)} className={cn(SECONDARY, 'text-danger-600', PRESS)}>
            {t('editor.storage.editor.removeSection')}
          </button>
        )}
        <button type="button" data-testid="storage-new-run" onClick={onNewRun} className={cn(SECONDARY, PRESS)}>
          {t('editor.storage.newRun')}
        </button>
      </div>
    </div>
  );

  // ── the footer: doors, estimate, done ──
  const targets = moduleId ? [moduleId] : members.map((m) => m.item.id);
  const hasMotion = useStorageView((s) => targets.some((id) => (s.motion[id]?.length ?? 0) > 0));
  const anyOpen = useStorageView((s) => targets.some((id) => isEntryOpen(s.open[id])));
  const noun = useStorageView((s) => nounOf(targets.flatMap((id) => (s.motion[id] ?? []).map((g) => g.kind))));
  const range = useFamilyRange('storage');
  const toggleDoors = () => {
    const view = useStorageView.getState();
    if (anyOpen) view.closeAll();
    else for (const id of targets) view.toggleItem(id);
  };

  return (
    <div ref={root} data-testid="storage-run" data-scope={moduleId ? 'one' : 'all'}>
      <div data-testid="storage-editor" className="contents" />
      <h3 ref={headingRef} tabIndex={-1} className="mb-2 text-[13px] font-medium text-ink-700 outline-none" data-testid="storage-summary-heading">
        {t(`editor.storage.run.${spec.family}`)} · {heightCm !== null ? t('editor.storage.editor.summary', { m: fmtM(wallM), cm: heightCm, count: runChoices?.members ?? members.length }) : ''}
      </h3>
      {/* The sticky block: strip, tabs and (İç düzen) the pinned elevation, which the interior editor portals into `slot`. */}
      <div className="sticky top-[-0.25rem] z-30 -mx-5 bg-ink-50 px-5 pb-2 pt-1" data-testid="storage-sticky">
        <StorageModuleStrip members={strip} value={moduleId} onChange={choose} />
        <div className="mt-1.5">
          <Tabs<StorageTab>
            label={t('editor.storage.editor.tabsLabel')}
            idBase={idBase}
            value={tab}
            onChange={setTab}
            testId="storage-tabs"
            options={STORAGE_TABS.map((v) => ({ value: v, label: t(`editor.storage.editor.tab.${v}`), testId: `storage-tab-${v}` }))}
          />
        </div>
      </div>
      {/* The picture's slot: the interior editor portals its elevation, hint and notice here; pinned under the tabs on a phone only. */}
      <div
        ref={setSlot}
        style={phone ? { top: headH - 4 } : undefined}
        className={cn('z-20 -mx-5 border-b border-ink-200 bg-ink-50 px-5 pb-2 pt-1 max-md:sticky', tab !== 'interior' && 'hidden')}
        data-testid="storage-pin-slot"
      />
      {panel('interior', <>{interiorBody}{ledRow}</>)}
      {panel('look', lookBody)}
      {panel('size', sizeBody)}
      <div
        className="sticky bottom-[calc(-1.25rem-env(safe-area-inset-bottom))] z-20 -mx-5 -mb-[calc(1.25rem+env(safe-area-inset-bottom))] mt-4 flex items-center gap-2 border-t border-ink-200 bg-ink-50 px-5 pb-[calc(0.75rem+env(safe-area-inset-bottom))] pt-3 md:-bottom-5 md:-mb-5 md:pb-5"
        data-testid="storage-footer"
      >
        {hasMotion && (
          <button type="button" data-testid="storage-doors" aria-pressed={anyOpen} onClick={toggleDoors} className={cn('h-11 shrink-0 rounded-full border border-ink-200 px-3 text-[13px] font-medium', PRESS)}>
            {t(anyOpen ? `editor.storage.closeLabel.${noun}` : `editor.storage.openLabel.${noun}`)}
          </button>
        )}
        {range ? <KitchenEstimateChip family="storage" placement="footer" /> : <span className="flex-1" />}
        <button type="button" data-testid="storage-done" onClick={onClose} className={cn('h-11 shrink-0 rounded-full bg-ink-950 px-5 text-sm font-semibold text-ink-50', PRESS_DARK)}>
          {t('editor.storage.editor.done')}
        </button>
      </div>
    </div>
  );
}

/** The Ölçüler tab of one bölüm: its width (the enabled ones, the reasons said once), then position and type under "Daha fazla seçenek". */
function StorageSizeOne({ id, setNote }: { id: string; setNote: (notice: string | null) => void }) {
  const { t } = useTranslation();
  const data = useModuleData(id);
  const [notice, setNoticeState] = useState<string | null>(null);
  const report = (n: string | null) => {
    setNoticeState(n);
    setNote(n);
  };
  // A refusal is shown here once; the sheet's note line is the one `StorageEditor` clears on the next action.
  useEffect(() => () => setNote(null), []); // eslint-disable-line react-hooks/exhaustive-deps
  if (!data.config || !data.payload) return null;
  const more = data.member || moduleTypesOf(data).length > 0;
  return (
    <div className="space-y-3" data-testid="storage-size-one">
      <ModuleWidthSection id={id} data={data} onResult={report} compactRefusals />
      <p className="min-h-5 text-[13px] text-warning-700" data-testid="storage-size-notice">{notice}</p>
      {more && (
        <Disclosure reveal title={t('editor.storage.editor.more')} testId="storage-size-one-more">
          <ModulePositionSection id={id} data={data} onResult={report} />
          <ModuleTypeSection id={id} data={data} onResult={report} />
        </Disclosure>
      )}
    </div>
  );
}
