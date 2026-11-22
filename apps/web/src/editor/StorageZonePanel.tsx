/**
 * CV3-09 §7.6 (09i) — the zone panel and the bay panel of the interior editor: kind chips (Raf / Askı / Çekmece), the count stepper,
 * the height field in cm with −/+ steppers (the remainder zone says "kalan"), the front control (Açık / Kapaklı / Camlı), "Üstüne
 * bölme ekle" and "Sil"; and for the bay: width stepper, "Bölme ekle", "Bölmeyi sil", "Ortadan ikiye böl", "Eşit dağıt", "Bu bölmeyi
 * kopyala", the hinge side and the layout presets. Every control is a 44 px target (`h-11`, `min-w-11`); the same panel serves the
 * desktop side sheet and the phone sheet (steppers replace the drags there). It only reports edits; `StorageInteriorEditor` applies them.
 */
import { useTranslation } from 'react-i18next';
import type { StorageInterior, StorageZoneFront, StorageZoneKind } from '@keyif/scene-schema';
import { ChipRadios, PRESS } from './KitchenControls';
import { cn } from '../lib/cn';
import {
  BAY_PRESETS,
  STEP_MM,
  canAddBay,
  canAddZone,
  canRemoveBay,
  countRange,
  presetZones,
  type BayPreset,
  type InteriorView,
  type ZoneRef,
} from './storageInterior';

export interface ZoneActions {
  setKind: (kind: StorageZoneKind) => void;
  setCount: (n: number) => void;
  setFront: (front: StorageZoneFront) => void;
  /** Whole millimetres. */
  setHeight: (mm: number) => void;
  stepHeight: (deltaMm: number) => void;
  addAbove: () => void;
  remove: () => void;
  stepWidth: (deltaMm: number) => void;
  addBay: () => void;
  removeBay: () => void;
  splitBay: () => void;
  equalize: () => void;
  copyBay: () => void;
  setHinge: (side: 'L' | 'R') => void;
  preset: (preset: BayPreset) => void;
}

const KINDS: StorageZoneKind[] = ['SHELVES', 'HANG', 'DRAWERS'];
const FRONTS: StorageZoneFront[] = ['OPEN', 'DOOR', 'GLASS'];
const BUTTON = cn('h-11 min-w-11 rounded-full border border-ink-200 px-3 text-[13px] font-medium disabled:opacity-40', PRESS);

/** A −/+ pair around a value; the buttons are named with what they change. */
function MiniStepper({
  label,
  value,
  onMinus,
  onPlus,
  minusName,
  plusName,
  testId,
  minusDisabled,
  plusDisabled,
}: {
  label: string;
  value: string;
  onMinus: () => void;
  onPlus: () => void;
  minusName: string;
  plusName: string;
  testId: string;
  minusDisabled?: boolean;
  plusDisabled?: boolean;
}) {
  return (
    <div className="flex items-center gap-1.5" role="group" aria-label={label} data-testid={testId}>
      <button type="button" className={BUTTON} aria-label={minusName} disabled={minusDisabled} onClick={onMinus} data-testid={`${testId}-minus`}>
        <span aria-hidden>−</span>
      </button>
      <span className="min-w-14 text-center text-[13px] font-semibold tabular-nums" aria-live="polite">
        {value}
      </span>
      <button type="button" className={BUTTON} aria-label={plusName} disabled={plusDisabled} onClick={onPlus} data-testid={`${testId}-plus`}>
        <span aria-hidden>+</span>
      </button>
    </div>
  );
}

export function StorageZonePanel({ view, sel, actions }: { view: InteriorView; sel: ZoneRef; actions: ZoneActions }) {
  const { t } = useTranslation();
  const zone = view.interior.bays[sel.bay]?.zones[sel.zone];
  const rz = view.resolved?.bays[sel.bay]?.zones[sel.zone];
  if (!zone) return null;
  const mmNow = rz ? Math.round((rz.y1 - rz.y0) / 10) : 0;
  const range = countRange(zone.kind);
  const rest = zone.h === undefined;
  const cm = (mm: number) => Math.round(mm / 10);
  const { declared } = view.ctx;
  return (
    <div className="space-y-3" data-testid="storage-zone-panel">
      <h4 className="text-[13px] font-semibold">{t('editor.storage.interior.zoneTitle', { bay: sel.bay + 1, zone: sel.zone + 1 })}</h4>
      <div>
        <p id="storage-kind-label" className="mb-1.5 text-xs text-ink-700">{t('editor.storage.interior.kind.label')}</p>
        <div data-testid="storage-kind">
          <ChipRadios
            labelledBy="storage-kind-label"
            value={zone.kind}
            onChange={(k) => actions.setKind(k)}
            options={KINDS.map((k) => ({ value: k, label: t(`editor.storage.interior.kind.${k}`), disabled: declared.zoneKinds.includes(k) ? null : t('editor.storage.interior.refuse.kind-unavailable') }))}
          />
        </div>
      </div>
      {range && (
        <MiniStepper
          label={t(`editor.storage.interior.count.${zone.kind as 'SHELVES' | 'DRAWERS'}`)}
          value={String(zone.n ?? 0)}
          minusName={t('editor.storage.interior.countMinus', { label: t(`editor.storage.interior.count.${zone.kind as 'SHELVES' | 'DRAWERS'}`) })}
          plusName={t('editor.storage.interior.countPlus', { label: t(`editor.storage.interior.count.${zone.kind as 'SHELVES' | 'DRAWERS'}`) })}
          onMinus={() => actions.setCount((zone.n ?? 0) - 1)}
          onPlus={() => actions.setCount((zone.n ?? 0) + 1)}
          minusDisabled={(zone.n ?? 0) <= range.min}
          plusDisabled={(zone.n ?? 0) >= range.max}
          testId="storage-count"
        />
      )}
      <div>
        <p className="mb-1.5 text-xs text-ink-700">
          {t('editor.storage.interior.height')}
          {rest && <span className="ml-1.5 rounded bg-ink-100 px-1.5 py-0.5 text-[11px]" data-testid="storage-remainder">{t('editor.storage.interior.remainder')}</span>}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <MiniStepper
            label={t('editor.storage.interior.height')}
            value={`${cm(mmNow)} cm`}
            minusName={t('editor.storage.interior.minus', { label: t('editor.storage.interior.height'), cm: 1 })}
            plusName={t('editor.storage.interior.plus', { label: t('editor.storage.interior.height'), cm: 1 })}
            onMinus={() => actions.stepHeight(-STEP_MM)}
            onPlus={() => actions.stepHeight(STEP_MM)}
            testId="storage-height-stepper"
          />
          <label className="flex items-center gap-1.5 text-xs text-ink-700">
            <span className="sr-only">{t('editor.storage.interior.height')} (cm)</span>
            <input
              type="number"
              inputMode="numeric"
              key={`${sel.bay}-${sel.zone}-${mmNow}`}
              defaultValue={cm(mmNow)}
              min={10}
              max={300}
              data-testid="storage-height-field"
              className="h-11 w-20 rounded-lg border border-ink-200 px-2 text-[13px]"
              onKeyDown={(e) => {
                if (e.key === 'Enter') actions.setHeight(Number((e.target as HTMLInputElement).value) * 10);
              }}
              onBlur={(e) => {
                const v = Number(e.target.value) * 10;
                if (Number.isFinite(v) && Math.abs(v - mmNow) >= 1) actions.setHeight(v);
              }}
            />
            cm
          </label>
        </div>
      </div>
      <div>
        <p id="storage-front-label" className="mb-1.5 text-xs text-ink-700">{t('editor.storage.interior.front.label')}</p>
        <div data-testid="storage-front">
          <ChipRadios
            labelledBy="storage-front-label"
            value={zone.front}
            onChange={(f) => actions.setFront(f)}
            options={FRONTS.map((f) => ({ value: f, label: t(`editor.storage.interior.front.${f}`), disabled: declared.fronts.includes(f) ? null : t('editor.storage.interior.refuse.front-unavailable') }))}
          />
        </div>
      </div>
      <div className="flex flex-wrap gap-1.5">
        <button type="button" className={BUTTON} onClick={actions.addAbove} disabled={canAddZone(view.interior, sel.bay, view.ctx) !== null} data-testid="storage-add-zone">
          {t('editor.storage.interior.addZone')}
        </button>
        <button type="button" className={BUTTON} onClick={actions.remove} disabled={(view.interior.bays[sel.bay]?.zones.length ?? 0) <= 1} data-testid="storage-remove-zone">
          {t('editor.storage.interior.removeZone')}
        </button>
      </div>
    </div>
  );
}

export function StorageBayPanel({ view, bay, actions }: { view: InteriorView; bay: number; actions: ZoneActions }) {
  const { t } = useTranslation();
  const interior: StorageInterior = view.interior;
  const b = interior.bays[bay];
  const rb = view.resolved?.bays[bay];
  if (!b) return null;
  const corner = view.moduleType === 'STORAGE_CORNER';
  const widthCm = rb ? Math.round((rb.x1 - rb.x0) / 100) : 0;
  const hasDoor = b.zones.some((z) => z.front === 'DOOR' || z.front === 'GLASS');
  const presets = BAY_PRESETS.filter((p) => presetZones(p, view.ctx, b.zones[0]?.front) !== null);
  return (
    <div className="space-y-3" data-testid="storage-bay-panel">
      <h4 className="text-[13px] font-semibold">{t('editor.storage.interior.bay.title')} {bay + 1}</h4>
      {!corner && interior.bays.length > 1 && (
        <MiniStepper
          label={t('editor.storage.interior.width')}
          value={`${Math.round(widthCm / 10)} cm`}
          minusName={t('editor.storage.interior.minus', { label: t('editor.storage.interior.width'), cm: 1 })}
          plusName={t('editor.storage.interior.plus', { label: t('editor.storage.interior.width'), cm: 1 })}
          onMinus={() => actions.stepWidth(-STEP_MM)}
          onPlus={() => actions.stepWidth(STEP_MM)}
          testId="storage-width-stepper"
        />
      )}
      <div className="flex flex-wrap gap-1.5">
        <button type="button" className={BUTTON} onClick={actions.addBay} disabled={canAddBay(interior, view.ctx) !== null} data-testid="storage-add-bay">{t('editor.storage.interior.bay.add')}</button>
        <button type="button" className={BUTTON} onClick={actions.removeBay} disabled={canRemoveBay(interior, view.ctx) !== null} data-testid="storage-remove-bay">{t('editor.storage.interior.bay.remove')}</button>
        <button type="button" className={BUTTON} onClick={actions.splitBay} disabled={canAddBay(interior, view.ctx) !== null} data-testid="storage-split-bay">{t('editor.storage.interior.bay.split')}</button>
        {!corner && interior.bays.length > 1 && (
          <button type="button" className={BUTTON} onClick={actions.equalize} data-testid="storage-equalize">{t('editor.storage.interior.bay.equalize')}</button>
        )}
        {interior.bays.length > 1 && (
          <button type="button" className={BUTTON} onClick={actions.copyBay} data-testid="storage-copy-bay">{t('editor.storage.interior.bay.copy')}</button>
        )}
      </div>
      {hasDoor && !corner && (
        <div>
          <p id={`storage-hinge-${bay}`} className="mb-1.5 text-xs text-ink-700">{t('editor.storage.interior.bay.hinge')}</p>
          <div data-testid="storage-hinge">
            <ChipRadios
              labelledBy={`storage-hinge-${bay}`}
              value={b.hinge ?? 'L'}
              onChange={(h) => actions.setHinge(h)}
              options={[
                { value: 'L' as const, label: t('editor.storage.interior.bay.hingeL') },
                { value: 'R' as const, label: t('editor.storage.interior.bay.hingeR') },
              ]}
            />
          </div>
        </div>
      )}
      <div>
        <p className="mb-1.5 text-xs text-ink-700">{t('editor.storage.interior.presets.title')}</p>
        <div className="flex flex-wrap gap-1.5" data-testid="storage-presets">
          {presets.map((p) => (
            <button key={p} type="button" className={BUTTON} onClick={() => actions.preset(p)} data-testid={`storage-preset-${p}`}>
              {t(`editor.storage.interior.presets.${p}`)}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
