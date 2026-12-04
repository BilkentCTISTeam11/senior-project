/**
 * CV3-09 §7.6 (09i) / CV3-09m (09m2) — the zone toolbar of the interior editor, directly under the elevation. A selected zone is named by
 * what is in it ("Askı · 152 cm"); the kind is three icon-and-text buttons (Raf / Askı / Çekmece), the count and height are −/+ steppers,
 * and "Yatay böl" (a zone above), "Dikey böl" (split the sütun) and "Sil" are always in reach. Everything rarer sits under "Daha fazla":
 * the front (Açık / Kapaklı / Camlı), the height in cm, the sütun's width, add / delete / equalise / copy, the hinge side and the layouts
 * for this sütun (`StorageBayPanel`). Every control is a 44 px target; the same toolbar serves the desktop side sheet and the phone sheet.
 * It only reports edits; `StorageInteriorEditor` applies them.
 */
import { useTranslation } from 'react-i18next';
import type { StorageInterior, StorageZoneFront, StorageZoneKind } from '@keyif/scene-schema';
import { Archive, Rows3, SeparatorHorizontal, SeparatorVertical, Shirt, Trash2 } from 'lucide-react';
import { ChipRadios, Disclosure, PRESS } from './KitchenControls';
import { cn } from '../lib/cn';
import {
  BAY_PRESETS,
  bayName,
  STEP_MM,
  canAddBay,
  canAddZone,
  canRemoveBay,
  countRange,
  presetZones,
  takesLed,
  cellLit,
  ledCellCount,
  type BayPreset,
  type InteriorView,
  type ZoneRef,
  zoneTitle,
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
  /** All of this zone's LEDs (offered while the module's LED option is on). */
  setLed: (on: boolean) => void;
  /** One shelf cell's LED, counted from the top (0-based). */
  setCellLed: (cell: number, on: boolean) => void;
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

const KIND_ICON: Record<StorageZoneKind, typeof Rows3> = { SHELVES: Rows3, HANG: Shirt, DRAWERS: Archive };
const ACTION = cn('flex h-11 min-w-11 flex-1 items-center justify-center gap-1.5 rounded-full border border-ink-200 px-3 text-[13px] font-medium disabled:opacity-40', PRESS);

export function StorageZonePanel({ view, sel, actions }: { view: InteriorView; sel: ZoneRef; actions: ZoneActions }) {
  const { t, i18n } = useTranslation();
  const zone = view.interior.bays[sel.bay]?.zones[sel.zone];
  const rz = view.resolved?.bays[sel.bay]?.zones[sel.zone];
  if (!zone) return null;
  const mmNow = rz ? Math.round((rz.y1 - rz.y0) / 10) : 0;
  const range = countRange(zone.kind);
  const rest = zone.h === undefined;
  const cm = (mm: number) => Math.round(mm / 10);
  const { declared } = view.ctx;
  const bays = view.interior.bays.length;
  return (
    <div className="space-y-3" data-testid="storage-zone-panel">
      <h4 className="text-[14px] font-semibold text-ink-950" data-testid="storage-zone-title">
        {zoneTitle(t, zone.kind, cm(mmNow))}
        {bays > 1 && <span className="ml-2 text-xs font-normal text-ink-700">{bayName(t, sel.bay, bays).toLocaleLowerCase(i18n.language)}</span>}
        {rest && <span className="ml-1.5 rounded bg-ink-100 px-1.5 py-0.5 text-[11px] font-normal" data-testid="storage-remainder">{t('editor.storage.interior.remainder')}</span>}
      </h4>
      <div data-testid="storage-kind">
        <ChipRadios
          label={t('editor.storage.interior.kind.label')}
          value={zone.kind}
          onChange={(k) => actions.setKind(k)}
          options={KINDS.map((k) => {
            const Icon = KIND_ICON[k];
            return {
              value: k,
              label: (
                <>
                  <Icon className="mr-1.5 size-4 shrink-0" aria-hidden />
                  {t(`editor.storage.interior.kind.${k}`)}
                </>
              ),
              disabled: declared.zoneKinds.includes(k) ? null : t('editor.storage.interior.refuse.kind-unavailable'),
            };
          })}
        />
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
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
        <MiniStepper
          label={t('editor.storage.interior.height')}
          value={`${cm(mmNow)} cm`}
          minusName={t('editor.storage.interior.minus', { label: t('editor.storage.interior.height'), cm: 1 })}
          plusName={t('editor.storage.interior.plus', { label: t('editor.storage.interior.height'), cm: 1 })}
          onMinus={() => actions.stepHeight(-STEP_MM)}
          onPlus={() => actions.stepHeight(STEP_MM)}
          testId="storage-height-stepper"
        />
      </div>
      {view.interior.led === true && takesLed(view.moduleType) && zone.kind !== 'DRAWERS' && (
        <ZoneLed zone={zone} actions={actions} />
      )}
      <div className="flex gap-1.5">
        <button type="button" className={ACTION} onClick={actions.addAbove} disabled={canAddZone(view.interior, sel.bay, view.ctx) !== null} data-testid="storage-add-zone">
          <SeparatorHorizontal className="size-4 shrink-0" aria-hidden />
          {t('editor.storage.interior.splitH')}
        </button>
        <button type="button" className={ACTION} onClick={actions.splitBay} disabled={canAddBay(view.interior, view.ctx) !== null} data-testid="storage-split-bay">
          <SeparatorVertical className="size-4 shrink-0" aria-hidden />
          {t('editor.storage.interior.splitV')}
        </button>
        <button type="button" className={ACTION} onClick={actions.remove} disabled={(view.interior.bays[sel.bay]?.zones.length ?? 0) <= 1} data-testid="storage-remove-zone">
          <Trash2 className="size-4 shrink-0" aria-hidden />
          {t('editor.storage.interior.delete')}
        </button>
      </div>
      <Disclosure reveal title={t('editor.storage.interior.more')} testId="storage-zone-more">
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
        <label className="flex items-center gap-1.5 text-xs text-ink-700">
          {t('editor.storage.interior.heightWrite')}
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
        <StorageBayPanel view={view} bay={sel.bay} actions={actions} />
      </Disclosure>
    </div>
  );
}

/**
 * The zone's LEDs: one switch for all of them and, in a shelf zone with shelves, one 44 px button per cell, numbered from the top.
 * A partly lit zone shows the switch half set; pressing it lights every cell.
 */
function ZoneLed({ zone, actions }: { zone: StorageInterior['bays'][number]['zones'][number]; actions: ZoneActions }) {
  const { t } = useTranslation();
  const cells = zone.kind === 'SHELVES' ? ledCellCount(zone) : 1;
  const lit = Array.from({ length: cells }, (_, i) => cellLit(zone, i));
  const all = lit.every(Boolean);
  const some = lit.some(Boolean);
  const name = (i: number) =>
    t(i === 0 ? 'editor.storage.interior.ledCellTop' : i === cells - 1 ? 'editor.storage.interior.ledCellBottom' : 'editor.storage.interior.ledCell', { n: i + 1 });
  return (
    <div data-testid="storage-zone-leds">
      <label className="flex min-h-11 items-center gap-2.5 text-[13px] text-ink-950">
        <input
          type="checkbox"
          className="size-5 accent-emerald-600"
          checked={all}
          ref={(el) => {
            if (el) el.indeterminate = some && !all;
          }}
          onChange={() => actions.setLed(!all)}
          data-testid="storage-zone-led"
        />
        {t('editor.storage.interior.zoneLed')}
      </label>
      {cells > 1 && (
        <div role="group" aria-label={t('editor.storage.interior.ledCells')}>
          <p className="mb-1.5 text-xs text-ink-700">{t('editor.storage.interior.ledCells')}</p>
          <div className="grid grid-cols-2 gap-1.5">
            {lit.map((on, i) => (
              <button
                key={i}
                type="button"
                aria-pressed={on}
                className={cn('flex h-11 min-w-11 items-center justify-between gap-2 rounded-lg border px-3 text-[13px] font-medium', on ? 'border-emerald-600 bg-emerald-50' : 'border-ink-200 text-ink-700', PRESS)}
                onClick={() => actions.setCellLed(i, !on)}
                data-testid={`storage-led-cell-${i + 1}`}
              >
                <span>{name(i)}</span>
                <span aria-hidden className="text-xs">{t(on ? 'editor.storage.interior.ledOn' : 'editor.storage.interior.ledOffState')}</span>
              </button>
            ))}
          </div>
        </div>
      )}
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
      <h4 className="text-[13px] font-semibold">{bayName(t, bay, interior.bays.length)}</h4>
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
        <p className="mb-1.5 text-xs text-ink-700">{t('editor.storage.interior.applyToBay')}</p>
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
