/**
 * CV3-10-3 (spec §4.1, §4.5) — the wall panel tool: Lambri (çıtalı SLAT, ahşap lambri BOARD) and Duvar paneli (boiserie FRAMED, düz FLAT) on one
 * sheet. A non-modal sheet like the storage tool's (the 3D view stays usable): first the wall (the plan picker, room walls only; a tap lays the
 * treatment over that wall's longest free stretch, one undo step), then style, height, span, finish and hidden LED, each one commit
 * (`wallToolActions`). Phone: steppers, 44 px targets, a sticky footer with the estimate line, the camera frames the treatment above the sheet.
 */
import { useEffect, useId, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { resolveWall } from '@keyif/scene-engine';
import { isDesignZoneOfKind, type KitchenRunWallRef, type WallLedEdge, type WallPanelStyle, type WallZone } from '@keyif/scene-schema';
import { cn } from '../../lib/cn';
import { useMediaQuery } from '../../lib/useMediaQuery';
import { CABINET_MATERIALS } from '../materials';
import { WALL_FAMILY_STYLES } from '../customDesignTypes';
import { useEditorStore } from '../editor.store';
import { ChipRadios, PRESS, PRESS_DARK } from '../KitchenControls';
import { KitchenPlanPicker } from '../KitchenPlanPicker';
import { frameCamera } from '../kitchenCamera';
import { visibleWindowOf } from '../storageFrame';
import { Sheet } from '../sheets/Sheet';
import { useSheetHeightReport } from '../useSheetHeightReport';
import { wallNoticeText } from '../designWalls/wallText';
import { useWallTool } from './wallTool.store';
import {
  createTreatment,
  defaultSpan,
  HALF_DEFAULT_CM,
  HALF_MAX_CM,
  HALF_MIN_CM,
  moveTreatment,
  removeTreatment,
  setTreatmentFinish,
  setTreatmentHeight,
  setTreatmentLed,
  setTreatmentSpan,
  setTreatmentStyle,
  WALL_FINISHES,
} from './wallToolActions';
import { WallEstimateChip } from './WallEstimate';

/** Phone: the sheet leaves the top 45 % to the 3D view, where the camera puts the treatment. */
const HALF_RATIO = 0.55;
/** The tool's own notice codes (`editor.wallTool.errors.*`); the rest are the wall editor's or layer issues. */
const TOOL_CODES = new Set(['wallFull', 'spanShort', 'halfRange']);
const LED_CHOICES = ['NONE', 'TOP', 'BOTTOM', 'BOTH'] as const;
type LedChoice = (typeof LED_CHOICES)[number];

const sectionClass = 'mt-4 first:mt-0';
const legendClass = 'mb-1.5 text-[13px] font-semibold text-ink-950';
const cmOf = (m: number) => Math.round(m * 100);

/** The style's procedural thumbnail (no image, no SVG ids). */
function StyleGlyph({ style }: { style: WallPanelStyle }) {
  const line = { stroke: 'currentColor', strokeWidth: 1.4, fill: 'none' } as const;
  return (
    <svg viewBox="0 0 28 28" className="size-6 shrink-0" aria-hidden="true" focusable="false">
      <rect x="2.5" y="2.5" width="23" height="23" rx="2" {...line} opacity="0.5" />
      {style === 'SLAT' && [6, 10, 14, 18, 22].map((x) => <rect key={x} x={x - 1} y="4" width="2" height="20" fill="currentColor" />)}
      {style === 'BOARD' && [8.5, 14, 19.5].map((x) => <line key={x} x1={x} y1="3" x2={x} y2="25" {...line} />)}
      {style === 'FRAMED' && (
        <>
          <line x1="3" y1="16" x2="25" y2="16" {...line} />
          <rect x="6" y="5" width="7" height="8" {...line} />
          <rect x="15" y="5" width="7" height="8" {...line} />
          <rect x="6" y="18.5" width="16" height="4.5" {...line} />
        </>
      )}
      {style === 'FLAT' && <rect x="5" y="5" width="18" height="18" fill="currentColor" opacity="0.25" />}
    </svg>
  );
}

function CmStepper({ label, value, onStep, testId, step = 5 }: { label: string; value: number; onStep: (delta: number) => void; testId: string; step?: number }) {
  const { t } = useTranslation();
  return (
    <div className="flex items-center justify-between gap-2" role="group" aria-label={label} data-testid={testId}>
      <span className="min-w-0 flex-1 text-[13px] text-ink-700">{label}</span>
      <button type="button" aria-label={t('editor.wallTool.minus', { label, cm: step })} onClick={() => onStep(-step)} className={cn('h-11 min-w-11 rounded-full border border-ink-200 px-2 text-[13px] font-medium', PRESS)}>
        <span aria-hidden>−{step}</span>
      </button>
      <span className="w-16 text-center text-sm font-semibold tabular-nums text-ink-950" aria-live="polite">
        {t('editor.wallTool.cm', { cm: value })}
      </span>
      <button type="button" aria-label={t('editor.wallTool.plus', { label, cm: step })} onClick={() => onStep(step)} className={cn('h-11 min-w-11 rounded-full border border-ink-200 px-2 text-[13px] font-medium', PRESS)}>
        <span aria-hidden>+{step}</span>
      </button>
    </div>
  );
}

export function WallToolSheet({ onClose }: { onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const family = useWallTool((s) => s.family);
  const zoneId = useWallTool((s) => s.zoneId);
  const picking = useWallTool((s) => s.picking);
  const notice = useWallTool((s) => s.notice);
  const room = useEditorStore((s) => s.room);
  const zones = useEditorStore((s) => s.scene?.designZones);
  const phone = !useMediaQuery('(min-width: 768px)');
  const ids = useId();
  useSheetHeightReport('wall-tool-sheet');

  const zone = useMemo(() => zones?.find((z): z is WallZone => z.id === zoneId && isDesignZoneOfKind(z, 'WALL_ZONE') && z.panel !== undefined), [zones, zoneId]);
  // An undone creation leaves the tool on no zone: back to the wall step.
  const step: 'wall' | 'edit' = zone && !picking ? 'edit' : 'wall';
  const wall = zone && room ? resolveWall(room, { wallId: zone.wallId }) : null;
  const wallIndex = wall?.index ?? -1;
  const ceiling = room?.ceilingHeight ?? 2.6;

  // The camera holds the treatment from the front, in the part of the canvas the sheet leaves free (on a new zone or a wall change).
  const frameKey = zone ? `${zone.id}:${zone.wallId}` : null;
  useEffect(() => {
    if (!frameKey || !room) return;
    const timer = window.setTimeout(() => {
      const z = useEditorStore.getState().scene?.designZones?.find((x): x is WallZone => x.id === frameKey.split(':')[0] && isDesignZoneOfKind(x, 'WALL_ZONE'));
      const seg = z ? resolveWall(room, { wallId: z.wallId })?.segment : null;
      const canvas = document.querySelector('canvas');
      if (!z || !seg || !canvas) return;
      const box = canvas.getBoundingClientRect();
      const sheet = document.querySelector('[data-testid="wall-tool-sheet"]')?.getBoundingClientRect();
      const covers = sheet && sheet.width > 0 ? [{ left: sheet.left - box.left, top: sheet.top - box.top }] : [];
      const mid = (z.from + z.to) / 2;
      const top = Math.min(z.top ?? ceiling, ceiling);
      const bottom = z.bottom ?? 0;
      frameCamera({
        target: [seg.start[0] + seg.dir[0] * mid, (top + bottom) / 2, seg.start[1] + seg.dir[1] * mid],
        normal: [seg.inwardNormal[0], seg.inwardNormal[1]],
        span: Math.max(0.6, z.to - z.from),
        height: Math.max(0.6, top - bottom),
        visible: visibleWindowOf({ width: box.width, height: box.height }, covers, phone),
      });
    }, 450);
    return () => window.clearTimeout(timer);
  }, [frameKey, room, ceiling, phone]);

  const onPick = (ref: KitchenRunWallRef) => {
    if (!('wallId' in ref)) return;
    const tool = useWallTool.getState();
    if (zone) {
      if (ref.wallId === zone.wallId || moveTreatment(zone.id, ref.wallId)) tool.setPicking(false);
      return;
    }
    const id = createTreatment(ref.wallId, family);
    if (id) tool.setZone(id);
  };

  const noticeLine = notice && (
    <p role="alert" data-testid="wall-tool-notice" data-code={notice.code} className="mb-3 rounded-xl bg-danger-50 px-3 py-2 text-xs text-danger-600">
      {TOOL_CODES.has(notice.code) ? t(`editor.wallTool.errors.${notice.code}`, notice.params ?? {}) : wallNoticeText(t, notice)}
    </p>
  );

  const body = () => {
    if (step === 'wall')
      return (
        <section>
          <h3 className="mb-1 text-[15px] font-semibold text-ink-950">{t('editor.wallTool.pickTitle')}</h3>
          <p className="mb-2 text-xs text-ink-700">{t('editor.wallTool.pickHint')}</p>
          {noticeLine}
          <KitchenPlanPicker picks={zone ? [{ wallId: zone.wallId }] : []} onToggle={onPick} compact roomWallsOnly />
          {zone && (
            <button type="button" onClick={() => useWallTool.getState().setPicking(false)} className={cn('mt-3 h-11 w-full rounded-full border border-ink-200 text-sm font-medium', PRESS)}>
              {t('editor.wallTool.keepWall')}
            </button>
          )}
        </section>
      );
    const panel = zone!.panel!;
    const styles = WALL_FAMILY_STYLES[family].includes(panel.style as never) ? WALL_FAMILY_STYLES[family] : ([...WALL_FAMILY_STYLES[family], panel.style] as const);
    const half = zone!.top !== undefined && zone!.top < ceiling - 1e-6;
    const topCm = half ? cmOf(zone!.top!) : HALF_DEFAULT_CM;
    const length = wall?.segment.length ?? zone!.to;
    const free = room ? defaultSpan(room, zones ?? [], zone!.wallId, zone!.id) : null;
    const finishes = WALL_FINISHES[family].includes(panel.finish?.key ?? '') || !panel.finish ? WALL_FINISHES[family] : [...WALL_FINISHES[family], panel.finish.key];
    const metres = (m: number) => m.toLocaleString(i18n.language.startsWith('tr') ? 'tr-TR' : 'en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return (
      <>
        {noticeLine}
        <div className="flex items-center gap-2 rounded-xl bg-ink-50 px-3 py-1.5" data-testid="wall-tool-wall">
          <span className="min-w-0 flex-1 text-[13px] text-ink-950">
            {t('editor.kitchen.pick.wall', { n: wallIndex + 1 })} · {metres(length)} m
          </span>
          <button type="button" onClick={() => useWallTool.getState().setPicking(true)} className={cn('h-11 rounded-full px-3 text-[13px] font-medium text-emerald-700', PRESS)}>
            {t('editor.wallTool.changeWall')}
          </button>
        </div>

        <fieldset className={sectionClass}>
          <legend id={`${ids}-style`} className={legendClass}>{t('editor.wallTool.styleTitle')}</legend>
          <ChipRadios
            labelledBy={`${ids}-style`}
            value={panel.style}
            options={styles.map((s) => ({ value: s, label: <span className="flex items-center gap-2"><StyleGlyph style={s} />{t(`editor.wallTool.style.${s}`)}</span> }))}
            onChange={(s) => setTreatmentStyle(zone!.id, s)}
          />
        </fieldset>

        <fieldset className={sectionClass}>
          <legend id={`${ids}-height`} className={legendClass}>{t('editor.wallTool.heightTitle')}</legend>
          <ChipRadios
            labelledBy={`${ids}-height`}
            value={half ? 'half' : 'full'}
            options={[
              { value: 'full', label: t('editor.wallTool.height.full') },
              { value: 'half', label: t('editor.wallTool.height.half') },
            ]}
            onChange={(v) => setTreatmentHeight(zone!.id, v === 'full' ? null : topCm)}
          />
          {half && (
            <div className="mt-2">
              <CmStepper
                label={t('editor.wallTool.height.top')}
                value={topCm}
                testId="wall-tool-top"
                onStep={(d) => setTreatmentHeight(zone!.id, Math.min(HALF_MAX_CM, Math.max(HALF_MIN_CM, topCm + d)))}
              />
            </div>
          )}
        </fieldset>

        <fieldset className={sectionClass}>
          <legend className={legendClass}>{t('editor.wallTool.spanTitle')}</legend>
          <div className="space-y-1.5">
            <CmStepper label={t('editor.wallTool.span.from')} value={cmOf(zone!.from)} testId="wall-tool-from" onStep={(d) => setTreatmentSpan(zone!.id, cmOf(zone!.from) + d, cmOf(zone!.to))} />
            <CmStepper label={t('editor.wallTool.span.to')} value={cmOf(zone!.to)} testId="wall-tool-to" onStep={(d) => setTreatmentSpan(zone!.id, cmOf(zone!.from), cmOf(zone!.to) + d)} />
          </div>
          <p className="mt-1 text-xs text-ink-700">{t('editor.wallTool.span.width', { m: metres(zone!.to - zone!.from) })}</p>
          {free && (free.from !== zone!.from || free.to !== zone!.to) && (
            <button type="button" data-testid="wall-tool-fill" onClick={() => setTreatmentSpan(zone!.id, cmOf(free.from), cmOf(free.to))} className={cn('mt-1.5 h-11 rounded-full border border-ink-200 px-4 text-[13px] font-medium', PRESS)}>
              {t('editor.wallTool.span.fill')}
            </button>
          )}
        </fieldset>

        <fieldset className={sectionClass}>
          <legend id={`${ids}-finish`} className={legendClass}>{t('editor.wallTool.finishTitle')}</legend>
          <div role="radiogroup" aria-labelledby={`${ids}-finish`} className="grid grid-cols-4 gap-2 sm:grid-cols-7">
            {finishes.map((key) => {
              const on = (panel.finish?.key ?? '') === key;
              const def = CABINET_MATERIALS[key as keyof typeof CABINET_MATERIALS];
              return (
                <button
                  key={key}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  data-testid={`wall-finish-${key}`}
                  onClick={() => setTreatmentFinish(zone!.id, key)}
                  className={cn('flex min-h-11 flex-col items-center gap-1 rounded-xl p-1 text-[11px] leading-tight text-ink-700', on ? 'ring-2 ring-emerald-500' : 'ring-1 ring-ink-200', PRESS)}
                >
                  <span aria-hidden className="block h-7 w-full rounded-lg ring-1 ring-ink-200" style={{ background: def?.color ?? '#ddd' }} />
                  <span className="line-clamp-2 text-center">{t(`editor.wallTool.finish.${key.replace('front.', '')}`, { defaultValue: key })}</span>
                </button>
              );
            })}
          </div>
        </fieldset>

        <fieldset className={sectionClass}>
          <legend id={`${ids}-led`} className={legendClass}>{t('editor.wallTool.led.title')}</legend>
          <ChipRadios<LedChoice>
            labelledBy={`${ids}-led`}
            value={(panel.led ?? 'NONE') as LedChoice}
            options={LED_CHOICES.map((v) => ({ value: v, label: t(`editor.wallTool.led.${v}`) }))}
            onChange={(v) => setTreatmentLed(zone!.id, v === 'NONE' ? null : (v as WallLedEdge))}
          />
          <p className="mt-1 text-xs text-ink-700">{t('editor.wallTool.led.note')}</p>
        </fieldset>

        {/* Sticky footer (the storage editor's): the estimate line, remove, done (clear of the phone's home bar). */}
        <div className="sticky bottom-[calc(-1.25rem-env(safe-area-inset-bottom))] z-20 -mx-5 -mb-[calc(1.25rem+env(safe-area-inset-bottom))] mt-4 flex items-center gap-2 border-t border-ink-200 bg-ink-50 px-5 pb-[calc(0.75rem+env(safe-area-inset-bottom))] pt-3 md:-bottom-5 md:-mb-5 md:pb-5" data-testid="wall-tool-footer">
          <WallEstimateChip placement="footer" zoneId={zone!.id} />
          <button
            type="button"
            data-testid="wall-tool-remove"
            onClick={() => {
              if (removeTreatment(zone!.id)) useWallTool.getState().setZone(null);
            }}
            className={cn('h-11 shrink-0 rounded-full border border-ink-200 px-4 text-[13px] font-medium text-danger-600', PRESS)}
          >
            {t('editor.wallTool.remove')}
          </button>
          <button type="button" data-testid="wall-tool-done" onClick={onClose} className={cn('h-11 shrink-0 rounded-full bg-ink-950 px-5 text-[13px] font-semibold text-white', PRESS_DARK)}>
            {t('editor.wallTool.done')}
          </button>
        </div>
      </>
    );
  };

  return (
    <Sheet title={t(`editor.wallTool.family.${family}`)} onClose={onClose} modal={false} testId="wall-tool-sheet" halfRatio={HALF_RATIO}>
      {body()}
    </Sheet>
  );
}
