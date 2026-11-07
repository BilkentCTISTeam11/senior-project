/**
 * CV3-05a §6.1 (05a2) — the Mutfak tool: a non-modal sheet (the 3D view stays usable, ≤ 45 % of a phone's height) with
 * two steps: pick the walls on the plan, then set up the kitchen (corners, fridge, wall units, options, look) with the
 * planner's live summary, then "Oluştur" (one undo step). The plan is computed once (`selectKitchenPreview`) for the
 * summary and the 3D ghost, and held still while a drag is in progress. Module editing (05a3) and run settings (05a4)
 * come after this part.
 */
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import {
  DEFAULT_KITCHEN_LOOK,
  kitchenChain,
  kitchenRoles,
  placementCount,
  type CornerChoice,
  type KitchenCornerOptions,
  type KitchenFridge,
  type KitchenLook,
  type KitchenPlan,
} from '@keyif/scene-engine';
import type { KitchenRunWallRef, RoomDocument } from '@keyif/scene-schema';
import { useMe } from '../auth/auth.api';
import { isEmbedded, postToHost } from '../embed/host';
import { cn } from '../lib/cn';
import { useEditorStore } from './editor.store';
import {
  kitchenFreeStretchText,
  kitchenRefusalText,
  kitchenWarningText,
  overPlacementLimit,
  planRefusal,
  type RunRefusal,
} from './kitchen';
import type { KitchenCreateRequest } from './kitchen.store';
import { KitchenModuleList } from './KitchenModuleList';
import { KitchenPalette } from './KitchenPalette';
import { KitchenPlanPicker, wallRefKey } from './KitchenPlanPicker';
import { selectKitchenPreview, selectSteadyScene } from './kitchenPreview';
import { ChipRadios, PRESS, PRESS_DARK, PRESS_ON, Toggle } from './KitchenControls';
import { Sheet } from './sheets/Sheet';

/** OD6: Solo 70 is preselected (and shown in the summary); the choice stays explicit. */
export const DEFAULT_DRAFT: KitchenCreateRequest = { picks: [], fridge: { kind: 'SOLO', width: 0.7 } };
const SOLO_WIDTHS = [0.6, 0.7, 0.8, 0.9] as const;
const LOOK_KINDS = ['frontFinish', 'handle', 'carcass', 'worktop'] as const;

const sectionClass = 'mt-4 first:mt-0';
const legendClass = 'mb-1.5 text-[13px] font-semibold text-ink-950';
const cmOf = (m: number) => Math.round(m * 100);

/** The room-wall numbers (as the picker shows them) of a corner's P (ending there) and Q (starting there) walls. */
const cornerWalls = (room: RoomDocument | null, vertex: number) => {
  const n = room?.floorPolygon.length ?? 1;
  return { P: ((vertex - 1 + n) % n) + 1, Q: vertex + 1 };
};

/** The corner chips of one chain vertex (OD4): L / Kör / Köşesiz, and "Devam eden duvar" for Kör and Köşesiz. */
function CornerChoiceRow({ option, value, index, onChange }: { option: KitchenCornerOptions; value: CornerChoice | null; index: number; onChange: (c: CornerChoice) => void }) {
  const { t } = useTranslation();
  const room = useEditorStore((s) => s.room);
  const owners = value?.type === 'BLIND' ? option.blindOwners : value?.type === 'NONE' ? option.noneOwners : [];
  const lReason = !option.allowL
    ? option.lBlocked?.what === 'angle'
      ? t('editor.kitchen.corner.lBlockedAngle')
      : t('editor.kitchen.corner.lBlocked', { what: t(`editor.kitchen.corner.what.${option.lBlocked?.what ?? 'wallEnd'}`) })
    : null;
  const pickType = (type: CornerChoice['type']) => {
    if (type === 'L') return onChange({ type: 'L', owner: 'Q' });
    const list = type === 'BLIND' ? option.blindOwners : option.noneOwners;
    onChange({ type, owner: value?.type === type ? value.owner : list.includes(option.defaultOwner) ? option.defaultOwner : (list[0] ?? option.defaultOwner) });
  };
  const walls = cornerWalls(room, option.vertex);
  const titleId = useId();
  const wallsId = useId();
  return (
    <div className="mb-3" data-testid={`kitchen-corner-${option.vertex}`}>
      <p id={titleId} className="mb-1 text-xs text-ink-700">{t('editor.kitchen.corner.n', { n: index + 1 })}</p>
      <ChipRadios
        labelledBy={titleId}
        value={value?.type ?? null}
        onChange={pickType}
        options={[
          { value: 'L', label: t('editor.kitchen.corner.L'), disabled: lReason },
          { value: 'BLIND', label: t('editor.kitchen.corner.BLIND'), disabled: option.blindOwners.length ? null : t('editor.kitchen.corner.blindBlocked') },
          { value: 'NONE', label: t('editor.kitchen.corner.NONE'), disabled: option.noneOwners.length ? null : t('editor.kitchen.corner.noneBlocked') },
        ]}
      />
      {!value && <p className="mt-1 text-xs text-warning-700">{t('editor.kitchen.corner.leftEmpty')}</p>}
      {value && value.type !== 'L' && owners.length > 1 && (
        // Review m8: a two-option radio group named after the walls the picker shows.
        <div className="mt-2">
          <p id={wallsId} className="mb-1 text-xs text-ink-700">{t('editor.kitchen.corner.continuingWall')}</p>
          <ChipRadios
            labelledBy={wallsId}
            value={value.owner}
            onChange={(owner) => onChange({ ...value, owner })}
            options={owners.map((o) => ({ value: o, label: t('editor.kitchen.pick.wall', { n: walls[o] }) }))}
          />
        </div>
      )}
    </div>
  );
}

/**
 * Review M3: the way to the plans never drops unsaved edits: the design is saved first; when it stays unsaved (a
 * refused save) leaving is confirmed. In the app's WebView the host opens its own plans screen (`nav`).
 */
function PlansLink({ onSave }: { onSave?: () => Promise<void> }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const go = async () => {
    if (useEditorStore.getState().dirty && onSave) await onSave().catch(() => undefined);
    if (useEditorStore.getState().dirty && !window.confirm(t('editor.kitchen.plansLeave'))) return;
    if (isEmbedded()) postToHost({ type: 'nav', path: '/plans', state: { reason: 'quota' } });
    else navigate('/plans', { state: { reason: 'quota' } });
  };
  return (
    <button type="button" className="underline" onClick={() => void go()} data-testid="kitchen-plans-link">
      {t('editor.kitchen.plans')}
    </button>
  );
}

export function KitchenSheet({ onClose, onSave }: { onClose: () => void; onSave?: () => Promise<void> }) {
  const { t, i18n } = useTranslation();
  const status = useEditorStore((s) => s.kitchenCatalog.status);
  const lineId = useEditorStore((s) => s.kitchenCatalog.lineId);
  const templates = useEditorStore((s) => s.templates);
  const room = useEditorStore((s) => s.room);
  const scene = useEditorStore(selectSteadyScene);
  const stored = useEditorStore((s) => s.kitchenDraft);
  const draft = stored ?? DEFAULT_DRAFT;
  const setDraft = useEditorStore((s) => s.setKitchenDraft);
  const setSheetHeight = useEditorStore((s) => s.setKitchenSheetHeight);
  const loadKitchenCatalog = useEditorStore((s) => s.loadKitchenCatalog);
  const createKitchen = useEditorStore((s) => s.createKitchen);
  const preview = useEditorStore(selectKitchenPreview);
  const lookId = useId();
  const me = useMe();
  const limit = me.data?.entitlements.placementsPerDesign.limit ?? null;
  // Review m11: the draft outlives a walkthrough round trip (the sheet remounts at its setup step).
  // 05a3: a design that already holds runs opens on its modules (the palette); "Yeni mutfak" starts the setup.
  const [step, setStep] = useState<'modules' | 'pick' | 'setup' | 'done'>(() =>
    stored?.picks.length ? 'setup' : useEditorStore.getState().scene?.kitchenRuns?.length ? 'modules' : 'pick',
  );
  const [created, setCreated] = useState<KitchenPlan['summary'] | null>(null);
  const [refusal, setRefusal] = useState<RunRefusal | null>(null);
  const insert = useEditorStore((s) => s.kitchenInsert);
  // Review a11y M4: a step change moves focus to the new step's heading (the button that was pressed is gone).
  const heading = useRef<HTMLHeadingElement>(null);
  const mounted = useRef(false);
  useEffect(() => {
    if (!mounted.current) {
      mounted.current = true;
      return;
    }
    heading.current?.focus();
  }, [step]);
  // Review mn10: "+" on the member toolbar shows the palette even from the pick or setup step.
  const paletteSeq = useEditorStore((s) => s.kitchenPaletteSeq);
  const seenPalette = useRef(paletteSeq);
  const runCount = useEditorStore((s) => s.scene?.kitchenRuns?.length ?? 0);
  useEffect(() => {
    if (paletteSeq === seenPalette.current) return;
    seenPalette.current = paletteSeq;
    if (runCount > 0) setStep('modules'); // eslint-disable-line react-hooks/set-state-in-effect
  }, [paletteSeq, runCount]);
  // Review a11y B1/M3/M4: after an insert or a removal, focus goes to the module's row (else to the sheet).
  const focusRequest = useEditorStore((s) => s.kitchenFocus);
  const seenFocus = useRef(focusRequest?.seq ?? 0);
  useEffect(() => {
    if (!focusRequest || focusRequest.seq === seenFocus.current) return;
    seenFocus.current = focusRequest.seq;
    const go = () => {
      const root = document.querySelector<HTMLElement>('[data-testid="kitchen-sheet"]')?.closest<HTMLElement>('[role="dialog"]');
      const row = focusRequest.target === 'sheet' ? null : root?.querySelector<HTMLElement>(`[data-module-row="${focusRequest.target}"] button`);
      // A row inside a collapsed list is display:none and cannot take focus: the dialog gets it instead.
      (row && !row.closest('[hidden]') ? row : root)?.focus();
    };
    go();
  }, [focusRequest]);

  useEffect(() => {
    if (status === 'idle') void loadKitchenCatalog();
  }, [status, loadKitchenCatalog]);
  useEffect(() => {
    if (!useEditorStore.getState().kitchenDraft) setDraft(DEFAULT_DRAFT);
  }, [setDraft]);
  // Review m3: the camera keeps the kitchen above the panel's measured height.
  useEffect(() => {
    const el = document.querySelector<HTMLDivElement>('[data-testid="kitchen-sheet"]');
    if (!el) return;
    const measure = () => setSheetHeight(Math.round(el.getBoundingClientRect().height));
    measure();
    if (typeof ResizeObserver === 'undefined') return () => setSheetHeight(0);
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => {
      ro.disconnect();
      setSheetHeight(0);
    };
  }, [setSheetHeight]);

  const options = useMemo(() => (lineId ? [...templates.values()].find((e) => e.lineId === lineId)?.lineOptions : undefined), [templates, lineId]);
  const roles = useMemo(() => (lineId ? kitchenRoles(templates, lineId) : null), [templates, lineId]);
  /** Review m6: the look chip shown for a kind (the engine default, else the first visible option); the plan builds it. */
  const shownLook = (kind: (typeof LOOK_KINDS)[number]) => {
    const list = options?.[kind].filter((o) => !o.hidden) ?? [];
    const chosen = draft.look?.[kind];
    if (chosen && list.some((o) => o.id === chosen)) return chosen;
    return list.some((o) => o.id === DEFAULT_KITCHEN_LOOK[kind]) ? DEFAULT_KITCHEN_LOOK[kind] : (list[0]?.id ?? DEFAULT_KITCHEN_LOOK[kind]);
  };
  // The draft the planner sees carries the shown look, so the chips are what gets built.
  useEffect(() => {
    if (!options || !stored) return;
    const look = Object.fromEntries(LOOK_KINDS.map((k) => [k, shownLook(k)])) as unknown as KitchenLook;
    if (LOOK_KINDS.some((k) => stored.look?.[k] !== look[k])) setDraft({ ...stored, look });
  }, [options, stored]); // eslint-disable-line react-hooks/exhaustive-deps

  const update = (patch: Partial<KitchenCreateRequest>) => {
    setRefusal(null);
    setDraft({ ...draft, ...patch });
  };
  const toggle = (ref: KitchenRunWallRef) => {
    const key = wallRefKey(ref);
    const picks = draft.picks.some((p) => wallRefKey(p) === key) ? draft.picks.filter((p) => wallRefKey(p) !== key) : [...draft.picks, ref];
    // A different chain resets the corner choices (they are per vertex of the chain).
    update({ picks, corners: undefined });
  };

  const chain = useMemo(() => (room && draft.picks.length ? kitchenChain(room, draft.picks, scene ?? undefined, templates) : null), [room, scene, templates, draft.picks]);
  const plan = preview?.plan ?? null;
  const summary = plan && !('refused' in plan) ? plan.summary : null;
  // Review M1: the corner chips stay on screen when a choice makes the plan refuse (the last good options).
  const [lastCorners, setLastCorners] = useState<KitchenCornerOptions[]>([]);
  if (summary && summary.corners !== lastCorners) setLastCorners(summary.corners);
  const corners = summary?.corners ?? (plan && 'refused' in plan && plan.refused === 'corner' ? lastCorners : []);
  const label = (o: { labelTr: string; labelEn: string }) => (i18n.language.startsWith('tr') ? o.labelTr : o.labelEn);

  const placements = scene ? (summary?.placements ?? 0) + placementCount(scene) : 0;
  const overQuota = overPlacementLimit(scene, limit);
  const willExceed = limit !== null && !!summary && placements > limit && placements > (scene ? placementCount(scene) : 0);
  const chainRefusal = chain && 'refused' in chain ? planRefusal(chain) : null;

  /**
   * Review M1: corners are evaluated in chain order, each seeing what the previous one took: a change at corner k drops
   * the stored choices of the corners after it, which take their preselect again.
   */
  const setCorner = (k: number, vertex: number, choice: CornerChoice) => {
    const later = new Set(corners.slice(k + 1).map((c) => c.vertex));
    const kept = Object.fromEntries(Object.entries(draft.corners ?? {}).filter(([v]) => !later.has(Number(v))));
    update({ corners: { ...kept, [vertex]: choice } });
  };

  const create = () => {
    const r = createKitchen(draft, limit);
    if (r.ok) {
      setCreated(r.summary ?? null);
      setStep('done');
      setDraft(null);
    } else setRefusal(r.refusal);
  };

  const body = () => {
    if (status === 'loading' || status === 'idle') return <p className="text-sm text-ink-700">{t('common.loading')}</p>;
    if (status === 'unavailable')
      return (
        <p className="text-sm text-warning-700">
          {t('editor.kitchen.unavailable')}
        </p>
      );
    if (step === 'done' || step === 'modules')
      return (
        <div data-testid={step === 'done' ? 'kitchen-done' : 'kitchen-modules'}>
          {step === 'done' && (
            <>
              <h3 ref={heading} tabIndex={-1} className="text-sm font-medium text-ink-950 outline-none">
                {t('editor.kitchen.done', { runs: created?.runs ?? 0, modules: created?.modules ?? 0 })}
              </h3>
              <SummaryLines summary={created} />
            </>
          )}
          <KitchenModuleList />
          <h3 ref={step === 'modules' ? heading : undefined} tabIndex={-1} className={cn(legendClass, 'mt-3 outline-none')}>
            {t('editor.kitchen.palette.title')}
          </h3>
          <KitchenPalette />
          <div className="mt-3 flex gap-2">
            <button
              type="button"
              className={cn('h-11 flex-1 rounded-full border border-ink-200 text-sm font-medium', PRESS)}
              onClick={() => {
                setDraft(DEFAULT_DRAFT);
                setStep('pick');
              }}
            >
              {t('editor.kitchen.newKitchen')}
            </button>
            <button type="button" className={cn('h-11 flex-1 rounded-full bg-ink-950 text-sm font-semibold text-ink-50', PRESS_DARK)} onClick={onClose}>
              {t('common.close')}
            </button>
          </div>
        </div>
      );
    if (step === 'pick')
      return (
        <div>
          <h3 ref={heading} tabIndex={-1} className="mb-1 text-[15px] font-semibold text-ink-950 outline-none">
            {t('editor.kitchen.step.pick')}
          </h3>
          <p className="mb-2 text-[13px] text-ink-700">{t('editor.kitchen.pick.hint')}</p>
          <KitchenPlanPicker picks={draft.picks} onToggle={toggle} />
          <p className="mt-2 text-[13px] font-medium" data-testid="kitchen-shape">
            {chain && !('refused' in chain) ? t(`editor.kitchen.shape.${chain.shape}`) : ''}
          </p>
          {chainRefusal && (
            <p className="mt-1 text-xs text-warning-700">
              {kitchenRefusalText(t, chainRefusal)}
            </p>
          )}
          <button
            type="button"
            disabled={!chain || 'refused' in chain}
            onClick={() => setStep('setup')}
            className={cn('mt-3 h-11 w-full rounded-full bg-ink-950 text-sm font-semibold text-ink-50 disabled:opacity-40', PRESS_DARK)}
          >
            {t('editor.kitchen.next')}
          </button>
        </div>
      );
    const fridge = draft.fridge;
    const wall0 = summary?.walls[0];
    const ceilingClose = summary?.walls.find((w) => w.ceilingClose !== null)?.ceilingClose ?? null;
    return (
      <div>
        <h3 ref={heading} tabIndex={-1} className="mb-1 text-[15px] font-semibold text-ink-950 outline-none">
          {t('editor.kitchen.step.setup')}
        </h3>
        {corners.length > 0 && (
          <fieldset className={sectionClass}>
            <legend className={legendClass}>{t('editor.kitchen.corner.title')}</legend>
            {corners.map((c, k) => (
              <CornerChoiceRow
                key={c.vertex}
                option={c}
                index={k}
                // Review m7: a corner the plan left empty shows no chip as chosen.
                value={draft.corners?.[c.vertex] ?? (c.planned === undefined ? c.preselect : c.planned)}
                onChange={(choice) => setCorner(k, c.vertex, choice)}
              />
            ))}
          </fieldset>
        )}
        <fieldset className={sectionClass}>
          <legend className={legendClass}>{t('editor.kitchen.fridge.title')}</legend>
          <ChipRadios<KitchenFridge['kind']>
            value={fridge.kind}
            // Review m5: picking Solo again keeps its width.
            onChange={(kind) => update({ fridge: kind === 'SOLO' ? { kind, width: fridge.kind === 'SOLO' ? fridge.width : 0.7 } : { kind } })}
            options={[
              { value: 'SOLO', label: t('editor.kitchen.fridge.solo') },
              { value: 'BUILT_IN', label: t('editor.kitchen.fridge.builtIn'), disabled: roles?.fridgeTall ? null : t('editor.kitchen.fridge.noTemplate') },
              { value: 'NONE', label: t('editor.kitchen.fridge.none') },
            ]}
          />
          {fridge.kind === 'SOLO' && (
            <div className="mt-2">
              <ChipRadios
                label={t('editor.kitchen.fridge.width')}
                value={String(fridge.width)}
                onChange={(w) => update({ fridge: { kind: 'SOLO', width: Number(w) as 0.6 | 0.7 | 0.8 | 0.9 } })}
                options={SOLO_WIDTHS.map((w) => ({ value: String(w), label: `${cmOf(w)} cm` }))}
              />
            </div>
          )}
          <div className="mt-2 flex flex-wrap gap-x-4">
            {roles?.ovenTall && <Toggle label={t('editor.kitchen.extras.ovenTall')} checked={!!draft.extras?.ovenTall} onChange={(v) => update({ extras: { ...draft.extras, ovenTall: v } })} />}
            {roles?.tall && <Toggle label={t('editor.kitchen.extras.pantry')} checked={!!draft.extras?.pantry} onChange={(v) => update({ extras: { ...draft.extras, pantry: v } })} />}
          </div>
        </fieldset>
        <fieldset className={sectionClass}>
          <legend className={legendClass}>{t('editor.kitchen.wallUnits')}</legend>
          <Toggle label={t('editor.kitchen.wallUnits')} checked={draft.wallUnits ?? true} onChange={(v) => update({ wallUnits: v })} testId="kitchen-wall-units" />
          {(draft.wallUnits ?? true) && wall0 && wall0.wallHeight !== null && (
            <>
              <p className="text-xs text-ink-700">
                {t('editor.kitchen.wallHeight.fromCeiling', {
                  cm: cmOf(wall0.wallHeight),
                  ceiling: wall0.ceiling.toLocaleString(i18n.language.startsWith('tr') ? 'tr-TR' : 'en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
                })}
              </p>
              <div className="mt-1.5">
                <ChipRadios
                  label={t('editor.kitchen.wallHeight.title')}
                  value={draft.wallHeight ? String(draft.wallHeight) : 'auto'}
                  onChange={(v) => update({ wallHeight: v === 'auto' ? undefined : (Number(v) as 0.72 | 0.9) })}
                  options={[
                    { value: 'auto', label: t('editor.kitchen.wallHeight.auto') },
                    { value: '0.72', label: '72 cm' },
                    { value: '0.9', label: '90 cm' },
                  ]}
                />
              </div>
            </>
          )}
          {(draft.wallUnits ?? true) && ceilingClose !== null && (
            <Toggle label={t('editor.kitchen.ceilingClose', { cm: cmOf(ceilingClose) })} checked={!!draft.ceilingClose} onChange={(v) => update({ ceilingClose: v })} />
          )}
        </fieldset>
        <fieldset className={sectionClass}>
          <legend className={legendClass}>{t('editor.kitchen.fill.title')}</legend>
          <ChipRadios
            value={draft.autoFill === false ? 'empty' : 'auto'}
            onChange={(v) => update({ autoFill: v === 'auto' })}
            options={[
              { value: 'auto', label: t('editor.kitchen.fill.auto') },
              { value: 'empty', label: t('editor.kitchen.fill.empty') },
            ]}
          />
          <Toggle label={t('editor.kitchen.endPanels')} checked={draft.endPanels ?? true} onChange={(v) => update({ endPanels: v })} />
          {summary?.doorSegments.map((d) => (
            <Toggle
              key={d.key}
              label={t('editor.kitchen.doorSegment', { cm: cmOf(d.u1 - d.u0) })}
              checked={!!draft.doorSegments?.includes(d.key)}
              onChange={(v) => update({ doorSegments: v ? [...(draft.doorSegments ?? []), d.key] : (draft.doorSegments ?? []).filter((k) => k !== d.key) })}
            />
          ))}
        </fieldset>
        {options && (
          <fieldset className={sectionClass}>
            <legend className={legendClass}>{t('editor.kitchen.look.title')}</legend>
            {LOOK_KINDS.map((kind) => {
              const list = options[kind].filter((o) => !o.hidden);
              if (!list.length) return null;
              return (
                <div key={kind} className="mb-2">
                  <p id={`${lookId}-${kind}`} className="mb-1 text-xs text-ink-700">{t(`editor.kitchen.look.${kind}`)}</p>
                  <ChipRadios
                    labelledBy={`${lookId}-${kind}`}
                    value={shownLook(kind)}
                    onChange={(id) => update({ look: { ...draft.look, [kind]: id } })}
                    options={list.map((o) => ({ value: o.id, label: label(o) }))}
                  />
                </div>
              );
            })}
          </fieldset>
        )}
        <section className={cn(sectionClass, 'rounded-xl bg-white p-3 ring-1 ring-ink-200')} aria-labelledby="kitchen-summary" data-testid="kitchen-summary">
          <h3 id="kitchen-summary" className={legendClass}>{t('editor.kitchen.summary.title')}</h3>
          {plan && 'refused' in plan ? (
            <p className="text-[13px] text-warning-700">{kitchenRefusalText(t, planRefusal(plan))}</p>
          ) : summary ? (
            <>
              <p className="text-[13px]">{t('editor.kitchen.summary.counts', { runs: summary.runs, modules: summary.modules })}</p>
              <p className={cn('text-[13px]', willExceed && 'font-medium text-warning-700')} data-testid="kitchen-placements">
                {limit === null ? t('editor.placements', { count: placements }) : t('editor.placementsOf', { count: placements, limit })}
              </p>
              {willExceed && (
                // Review m4: the summary says so before Oluştur, which stays disabled.
                <p className="text-[13px] text-warning-700" data-testid="kitchen-will-exceed">
                  {t('editor.placementLimit')} {t('editor.kitchen.quotaHint')} <PlansLink onSave={onSave} />
                </p>
              )}
              <p className="text-[13px]">{t(summary.sink ? 'editor.kitchen.summary.sink' : 'editor.kitchen.noSink')}</p>
              {summary.cookingZone && <p className="text-[13px]">{t('editor.kitchen.summary.cookingZone')}</p>}
              <p className="text-[13px]">{t(`editor.kitchen.summary.fridge.${fridge.kind}`, { cm: fridge.kind === 'SOLO' ? cmOf(fridge.width) : 0 })}</p>
              <SummaryLines summary={summary} />
            </>
          ) : (
            <p className="text-[13px] text-ink-700">{t('common.loading')}</p>
          )}
        </section>
        {overQuota && (
          <p className="mt-3 text-[13px] text-warning-700" data-testid="kitchen-over-quota">
            {t('editor.kitchen.overQuota')} <PlansLink onSave={onSave} />
          </p>
        )}
        <div className="mt-2 text-[13px] text-warning-700" data-testid="kitchen-refusal">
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
            data-testid="kitchen-create"
            disabled={!summary || willExceed}
            onClick={create}
            className={cn('h-11 flex-[2] rounded-full bg-emerald-600 text-sm font-semibold text-white disabled:opacity-40', PRESS_ON, 'active:bg-emerald-700')}
          >
            {t('editor.kitchen.create')}
          </button>
        </div>
      </div>
    );
  };

  // Review a11y m2 / M4: ONE live region, mounted with the sheet (VoiceOver skips regions created with their text): the
  // shape of the picked walls and why they do not work, the refusal of Oluştur, the quota, and "Hedef seçin".
  const live =
    status === 'unavailable'
      ? t('editor.kitchen.unavailable')
      : status !== 'ready'
        ? ''
        : step === 'pick'
        ? [chain && !('refused' in chain) ? t(`editor.kitchen.shape.${chain.shape}`) : '', chainRefusal ? kitchenRefusalText(t, chainRefusal) : ''].filter(Boolean).join('. ')
        : step === 'setup'
          ? [overQuota ? t('editor.kitchen.overQuota') : '', refusal ? kitchenRefusalText(t, refusal) : ''].filter(Boolean).join(' ')
          : insert
            ? t('editor.kitchen.palette.pickTarget')
            : '';
  return (
    <Sheet title={t('editor.kitchen.title')} onClose={onClose} modal={false} testId="kitchen-sheet">
      <p role="status" aria-live="polite" className="sr-only" data-testid="kitchen-live">
        {live}
      </p>
      {body()}
    </Sheet>
  );
}

function SummaryLines({ summary }: { summary: KitchenPlan['summary'] | null }) {
  const { t } = useTranslation();
  if (!summary) return null;
  return (
    <ul className="mt-1.5 list-disc space-y-0.5 pl-4 text-[13px] text-ink-700" data-testid="kitchen-warnings">
      {summary.warnings.map((w, k) => (
        <li key={k}>{kitchenWarningText(t, w)}</li>
      ))}
      {summary.freeStretches.map((f, k) => (
        <li key={`f${k}`}>{kitchenFreeStretchText(t, f.u1 - f.u0)}</li>
      ))}
    </ul>
  );
}
