/**
 * CV3-05a §6.1 (05a2) — the Mutfak tool: a non-modal sheet (the 3D view stays usable, ≤ 45 % of a phone's height) with
 * two steps: pick the walls on the plan, then set up the kitchen (corners, fridge, wall units, options, look) with the
 * planner's live summary, then "Oluştur" (one undo step). The 3D ghost of the plan is `KitchenGhost`, fed by the same
 * draft in the store. Module editing (05a3) and run settings (05a4) come after this part.
 */
import { useEffect, useId, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import {
  kitchenChain,
  kitchenRoles,
  placementCount,
  type CornerChoice,
  type KitchenCornerOptions,
  type KitchenFridge,
  type KitchenPlan,
  type KitchenPlanRefusal,
} from '@keyif/scene-engine';
import type { KitchenRunWallRef } from '@keyif/scene-schema';
import { useMe } from '../auth/auth.api';
import { Chip } from '../components/ui/Chip';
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
import { KitchenPlanPicker, wallRefKey } from './KitchenPlanPicker';
import { Sheet } from './sheets/Sheet';

/** OD6: Solo 70 is preselected (and shown in the summary); the choice stays explicit. */
export const DEFAULT_DRAFT: KitchenCreateRequest = { picks: [], fridge: { kind: 'SOLO', width: 0.7 } };
const SOLO_WIDTHS = [0.6, 0.7, 0.8, 0.9] as const;

const sectionClass = 'mt-4 first:mt-0';
const legendClass = 'mb-1.5 text-[13px] font-semibold text-ink-950';

/** A radio group of chips (§6.5: chips are radio groups; a disabled one names its reason). */
function ChipRadios<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: { value: T; label: string; disabled?: string | null }[];
  onChange: (value: T) => void;
}) {
  const id = useId();
  return (
    <div role="radiogroup" aria-label={label} className="flex flex-wrap gap-1.5">
      {options.map((o) => (
        <span key={o.value} className="contents">
          <Chip
            role="radio"
            aria-checked={value === o.value}
            aria-pressed={undefined}
            active={value === o.value}
            disabled={!!o.disabled}
            aria-describedby={o.disabled ? `${id}-${o.value}` : undefined}
            onClick={() => onChange(o.value)}
            className="h-11"
          >
            {o.label}
          </Chip>
          {o.disabled && (
            <span id={`${id}-${o.value}`} className="w-full text-xs text-ink-500">
              {o.disabled}
            </span>
          )}
        </span>
      ))}
    </div>
  );
}

function Toggle({ label, checked, onChange, testId }: { label: string; checked: boolean; onChange: (v: boolean) => void; testId?: string }) {
  return (
    <label className="flex min-h-11 items-center gap-2.5 text-[13px] text-ink-950">
      <input type="checkbox" className="size-5 accent-emerald-600" checked={checked} onChange={(e) => onChange(e.target.checked)} data-testid={testId} />
      {label}
    </label>
  );
}

const cmOf = (m: number) => Math.round(m * 100);

/** The corner chips of one chain vertex (OD4): L / Kör / Köşesiz, and "Devam eden duvar" for Kör and Köşesiz. */
function CornerChoiceRow({ option, value, index, onChange }: { option: KitchenCornerOptions; value: CornerChoice; index: number; onChange: (c: CornerChoice) => void }) {
  const { t } = useTranslation();
  const owners = value.type === 'BLIND' ? option.blindOwners : value.type === 'NONE' ? option.noneOwners : [];
  const lReason = !option.allowL
    ? t('editor.kitchen.corner.lBlocked', { what: t(`editor.kitchen.corner.what.${option.lBlocked?.what ?? 'wallEnd'}`) })
    : null;
  const pickType = (type: CornerChoice['type']) => {
    if (type === 'L') return onChange({ type: 'L', owner: 'Q' });
    const list = type === 'BLIND' ? option.blindOwners : option.noneOwners;
    onChange({ type, owner: list.includes(option.defaultOwner) ? option.defaultOwner : (list[0] ?? option.defaultOwner) });
  };
  return (
    <div className="mb-3" data-testid={`kitchen-corner-${option.vertex}`}>
      <p className="mb-1 text-xs text-ink-700">{t('editor.kitchen.corner.n', { n: index + 1 })}</p>
      <ChipRadios
        label={t('editor.kitchen.corner.n', { n: index + 1 })}
        value={value.type}
        onChange={pickType}
        options={[
          { value: 'L', label: t('editor.kitchen.corner.L'), disabled: lReason },
          { value: 'BLIND', label: t('editor.kitchen.corner.BLIND'), disabled: option.blindOwners.length ? null : t('editor.kitchen.corner.blindBlocked') },
          { value: 'NONE', label: t('editor.kitchen.corner.NONE'), disabled: option.noneOwners.length ? null : t('editor.kitchen.corner.noneBlocked') },
        ]}
      />
      {value.type !== 'L' && owners.length > 1 && (
        <Toggle
          label={t('editor.kitchen.corner.continuingWall', { wall: t(value.owner === 'P' ? 'editor.kitchen.corner.first' : 'editor.kitchen.corner.second') })}
          checked={value.owner === 'P'}
          onChange={(p) => onChange({ ...value, owner: p ? 'P' : 'Q' })}
        />
      )}
    </div>
  );
}

export function KitchenSheet({ onClose }: { onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const status = useEditorStore((s) => s.kitchenCatalog.status);
  const lineId = useEditorStore((s) => s.kitchenCatalog.lineId);
  const templates = useEditorStore((s) => s.templates);
  const room = useEditorStore((s) => s.room);
  const scene = useEditorStore((s) => s.scene);
  const draft = useEditorStore((s) => s.kitchenDraft) ?? DEFAULT_DRAFT;
  const setDraft = useEditorStore((s) => s.setKitchenDraft);
  const loadKitchenCatalog = useEditorStore((s) => s.loadKitchenCatalog);
  const previewKitchen = useEditorStore((s) => s.previewKitchen);
  const createKitchen = useEditorStore((s) => s.createKitchen);
  const me = useMe();
  const limit = me.data?.entitlements.placementsPerDesign.limit ?? null;
  const [step, setStep] = useState<'pick' | 'setup' | 'done'>('pick');
  const [created, setCreated] = useState<KitchenPlan['summary'] | null>(null);
  const [refusal, setRefusal] = useState<RunRefusal | null>(null);

  useEffect(() => {
    if (status === 'idle') void loadKitchenCatalog();
  }, [status, loadKitchenCatalog]);
  // The draft (and so the ghost) lives while the sheet is open.
  useEffect(() => {
    if (!useEditorStore.getState().kitchenDraft) setDraft(DEFAULT_DRAFT);
    return () => setDraft(null);
  }, [setDraft]);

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
  const plan = useMemo<KitchenPlan | KitchenPlanRefusal | null>(
    () => (status === 'ready' && step === 'setup' && draft.picks.length ? previewKitchen(draft) : null),
    [status, step, draft, previewKitchen, scene, room], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const summary = plan && !('refused' in plan) ? plan.summary : null;
  const options = useMemo(() => {
    const entry = lineId ? [...templates.values()].find((e) => e.lineId === lineId) : undefined;
    return entry?.lineOptions;
  }, [templates, lineId]);
  const roles = useMemo(() => (lineId ? kitchenRoles(templates, lineId) : null), [templates, lineId]);
  const label = (o: { labelTr: string; labelEn: string }) => (i18n.language.startsWith('tr') ? o.labelTr : o.labelEn);

  const placements = scene ? (summary?.placements ?? 0) + countOf(scene) : 0;
  const overQuota = overPlacementLimit(scene, limit);
  const chainRefusal = chain && 'refused' in chain ? planRefusal(chain) : null;

  const create = () => {
    const r = createKitchen(draft, limit);
    if (r.ok) {
      setCreated(r.summary ?? null);
      setStep('done');
      setDraft(null);
    } else setRefusal(r.refusal);
  };

  const body = () => {
    if (status === 'loading' || status === 'idle') return <p className="text-sm text-ink-500">{t('common.loading')}</p>;
    if (status === 'unavailable')
      return (
        <p role="status" className="text-sm text-warning-600">
          {t('editor.kitchen.unavailable')}
        </p>
      );
    if (step === 'done')
      return (
        <div data-testid="kitchen-done">
          <p className="text-sm font-medium text-ink-950">{t('editor.kitchen.done', { runs: created?.runs ?? 0, modules: created?.modules ?? 0 })}</p>
          <SummaryLines summary={created} />
          <button type="button" className="mt-4 h-11 w-full rounded-full bg-ink-950 text-sm font-semibold text-ink-50" onClick={onClose}>
            {t('common.close')}
          </button>
        </div>
      );
    if (step === 'pick')
      return (
        <div>
          <p className="mb-2 text-[13px] text-ink-700">{t('editor.kitchen.pick.hint')}</p>
          <KitchenPlanPicker picks={draft.picks} onToggle={toggle} />
          <p className="mt-2 text-[13px] font-medium" data-testid="kitchen-shape">
            {chain && !('refused' in chain) ? t(`editor.kitchen.shape.${chain.shape}`) : ''}
          </p>
          {chainRefusal && (
            <p role="status" className="mt-1 text-xs text-warning-600">
              {kitchenRefusalText(t, chainRefusal)}
            </p>
          )}
          <button
            type="button"
            disabled={!chain || 'refused' in chain}
            onClick={() => setStep('setup')}
            className="mt-3 h-11 w-full rounded-full bg-ink-950 text-sm font-semibold text-ink-50 disabled:opacity-40"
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
        {summary && summary.corners.length > 0 && (
          <fieldset className={sectionClass}>
            <legend className={legendClass}>{t('editor.kitchen.corner.title')}</legend>
            {summary.corners.map((c, k) => (
              <CornerChoiceRow
                key={c.vertex}
                option={c}
                index={k}
                value={draft.corners?.[c.vertex] ?? c.planned ?? c.preselect}
                onChange={(choice) => update({ corners: { ...draft.corners, [c.vertex]: choice } })}
              />
            ))}
          </fieldset>
        )}
        <fieldset className={sectionClass}>
          <legend className={legendClass}>{t('editor.kitchen.fridge.title')}</legend>
          <ChipRadios<KitchenFridge['kind']>
            label={t('editor.kitchen.fridge.title')}
            value={fridge.kind}
            onChange={(kind) => update({ fridge: kind === 'SOLO' ? { kind, width: 0.7 } : { kind } })}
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
              <p className="text-xs text-ink-700">{t('editor.kitchen.wallHeight.fromCeiling', { cm: cmOf(wall0.wallHeight), ceiling: (wall0.ceiling).toLocaleString(i18n.language.startsWith('tr') ? 'tr-TR' : 'en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) })}</p>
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
            label={t('editor.kitchen.fill.title')}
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
            {(['frontFinish', 'handle', 'carcass', 'worktop'] as const).map((kind) => {
              const list = options[kind].filter((o) => !o.hidden);
              if (!list.length) return null;
              const defaults = { frontFinish: 'white-matt', handle: 'bar-steel', carcass: 'white', worktop: 'white-quartz' };
              return (
                <div key={kind} className="mb-2">
                  <p className="mb-1 text-xs text-ink-700">{t(`editor.kitchen.look.${kind}`)}</p>
                  <ChipRadios
                    label={t(`editor.kitchen.look.${kind}`)}
                    value={draft.look?.[kind] ?? (list.some((o) => o.id === defaults[kind]) ? defaults[kind] : list[0]!.id)}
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
            <p className="text-[13px] text-warning-600">{kitchenRefusalText(t, planRefusal(plan))}</p>
          ) : summary ? (
            <>
              <p className="text-[13px]">{t('editor.kitchen.summary.counts', { runs: summary.runs, modules: summary.modules })}</p>
              <p className="text-[13px]" data-testid="kitchen-placements">
                {limit === null ? t('editor.placements', { count: placements }) : t('editor.placementsOf', { count: placements, limit })}
              </p>
              <p className="text-[13px]">{t(summary.sink ? 'editor.kitchen.summary.sink' : 'editor.kitchen.noSink')}</p>
              {summary.cookingZone && <p className="text-[13px]">{t('editor.kitchen.summary.cookingZone')}</p>}
              <p className="text-[13px]">{t(`editor.kitchen.summary.fridge.${fridge.kind}`, { cm: fridge.kind === 'SOLO' ? cmOf(fridge.width) : 0 })}</p>
              <SummaryLines summary={summary} />
            </>
          ) : (
            <p className="text-[13px] text-ink-500">{t('common.loading')}</p>
          )}
        </section>
        {overQuota && (
          <p role="alert" className="mt-3 text-[13px] text-warning-600" data-testid="kitchen-over-quota">
            {t('editor.kitchen.overQuota')} <Link to="/plans" className="underline">{t('editor.kitchen.plans')}</Link>
          </p>
        )}
        <div role="status" aria-live="polite" className="mt-2 text-[13px] text-warning-600" data-testid="kitchen-refusal">
          {refusal ? (
            <>
              {kitchenRefusalText(t, refusal)}
              {refusal.key === 'editor.placementLimit' && (
                <>
                  {' '}
                  <span>{t('editor.kitchen.quotaHint')}</span> <Link to="/plans" className="underline">{t('editor.kitchen.plans')}</Link>
                </>
              )}
            </>
          ) : null}
        </div>
        <div className="mt-3 flex gap-2">
          <button type="button" className="h-11 flex-1 rounded-full border border-ink-200 text-sm font-medium" onClick={() => setStep('pick')}>
            {t('catalog.back')}
          </button>
          <button
            type="button"
            data-testid="kitchen-create"
            disabled={!summary}
            onClick={create}
            className="h-11 flex-[2] rounded-full bg-emerald-600 text-sm font-semibold text-white disabled:opacity-40"
          >
            {t('editor.kitchen.create')}
          </button>
        </div>
      </div>
    );
  };

  return (
    <Sheet title={t('editor.kitchen.title')} onClose={onClose} modal={false} testId="kitchen-sheet">
      {body()}
    </Sheet>
  );
}

/** Placements of the current design (`placementCount`, a run is one). */
function countOf(scene: Parameters<typeof overPlacementLimit>[0]): number {
  return scene ? placementCount(scene) : 0;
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
