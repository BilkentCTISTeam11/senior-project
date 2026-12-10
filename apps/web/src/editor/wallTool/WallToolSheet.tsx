/**
 * CV3-10-3 (spec §4.1, §4.5) — the wall panel tool: Lambri (çıtalı SLAT, ahşap lambri BOARD) and Duvar paneli (boiserie FRAMED, düz FLAT) on one
 * sheet. A non-modal sheet like the storage tool's (the 3D view stays usable): first the wall (the plan picker, room walls only; a tap lays the
 * treatment over that wall's longest free stretch, one undo step), then style, height, span, finish and hidden LED, each one commit
 * (`wallToolActions`). Phone: steppers, 44 px targets, a sticky footer with the estimate line, the camera frames the treatment above the sheet.
 */
import { useEffect, useId, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { resolveWall } from '@keyif/scene-engine';
import { isDesignZoneOfKind, WALL_TREATMENT_LIMITS, type KitchenRunWallRef, type WallLedEdge, type WallPanelStyle, type WallRecess, type WallZone } from '@keyif/scene-schema';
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
import { STORAGE_LINE_SLUG } from '../kitchen';
import { useWallTool, type WallPreset } from './wallTool.store';
import {
  addRecess,
  createTreatment,
  createTvWall,
  defaultSpan,
  familyOfStyle,
  freeStretches,
  groupZonesOf,
  RECESS_LINING_CM,
  recessMaxDepth,
  removeGroup,
  removeRecess,
  setRecess,
  setRecessLining,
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
const TOOL_CODES = new Set(['wallFull', 'spanShort', 'halfRange', 'recessCap', 'recessNoRoom', 'recessSmall', 'tvLoading', 'tvUnavailable', 'tvNoRoom', 'tvLimit']);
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

function CmStepper({
  label,
  value,
  onStep,
  testId,
  step = 5,
  count = false,
}: {
  label: string;
  value: number;
  onStep: (delta: number) => void;
  testId: string;
  step?: number;
  /** A plain count (shelves), not centimetres. */
  count?: boolean;
}) {
  const { t } = useTranslation();
  const less = count ? t('editor.wallTool.less', { label }) : t('editor.wallTool.minus', { label, cm: step });
  const more = count ? t('editor.wallTool.more', { label }) : t('editor.wallTool.plus', { label, cm: step });
  return (
    <div className="flex items-center justify-between gap-2" role="group" aria-label={label} data-testid={testId}>
      <span className="min-w-0 flex-1 text-[13px] text-ink-700">{label}</span>
      <button type="button" aria-label={less} onClick={() => onStep(-step)} className={cn('h-11 min-w-11 rounded-full border border-ink-200 px-2 text-[13px] font-medium', PRESS)}>
        <span aria-hidden>{count ? '−' : `−${step}`}</span>
      </button>
      <span className="w-16 text-center text-sm font-semibold tabular-nums text-ink-950" aria-live="polite" data-testid={`${testId}-value`}>
        {count ? value : t('editor.wallTool.cm', { cm: value })}
      </span>
      <button type="button" aria-label={more} onClick={() => onStep(step)} className={cn('h-11 min-w-11 rounded-full border border-ink-200 px-2 text-[13px] font-medium', PRESS)}>
        <span aria-hidden>{count ? '+' : `+${step}`}</span>
      </button>
    </div>
  );
}

/** One on/off row of the open niche. */
function RecessSwitch({ label, testId, on, onToggle, disabled = false, title }: { label: string; testId: string; on: boolean; onToggle: () => void; disabled?: boolean; title?: string | undefined }) {
  const { t } = useTranslation();
  return (
    <div className="flex items-center justify-between gap-2">
      <span className="text-[13px] text-ink-700">{label}</span>
      <button
        type="button"
        role="switch"
        aria-label={label}
        aria-checked={on}
        disabled={disabled}
        title={title}
        data-testid={testId}
        onClick={onToggle}
        className={cn('min-h-11 min-w-11 rounded-full px-3 text-xs font-medium disabled:opacity-50', on ? 'bg-amber-400 text-ink-950' : 'bg-ink-200 text-ink-600', PRESS)}
      >
        {on ? t('editor.on') : t('editor.off')}
      </button>
    </div>
  );
}

/** CV3-10-4 (spec §4.3): the niches of a treated zone: one chip per recess, "Niş ekle", the lining depth, and the open recess's sizes. */
function RecessEditor({ zone }: { zone: WallZone }) {
  const { t } = useTranslation();
  const ids = useId();
  const openId = useWallTool((s) => s.recessId);
  // CV3-11 §10: the side, shelf and back lights need both flags (they write a WALL_ZONE).
  const extras = useEditorStore((s) => s.lightLinesEnabled && s.wallTreatmentsEnabled);
  const recesses = zone.recesses ?? [];
  const open: WallRecess | undefined = recesses.find((r) => r.id === openId) ?? recesses[0];
  const full = recesses.length >= WALL_TREATMENT_LIMITS.recessesPerZone;
  const lining = cmOf(zone.protrusion ?? 0);
  const patch = (p: Parameters<typeof setRecess>[2]) => open && setRecess(zone.id, open.id, p);
  const moveBy = (keys: readonly ['from', 'to'] | readonly ['bottom', 'top'], d: number) =>
    open && patch({ [keys[0]]: open[keys[0]] + d / 100, [keys[1]]: open[keys[1]] + d / 100 });
  return (
    <fieldset className={sectionClass} data-testid="wall-tool-recesses">
      <legend id={`${ids}-recess`} className={legendClass}>{t('editor.wallTool.recess.title')}</legend>
      <div className="flex flex-wrap gap-2">
        {recesses.map((r, i) => (
          <button
            key={r.id}
            type="button"
            aria-pressed={r.id === open?.id}
            data-testid={`wall-recess-${i + 1}`}
            onClick={() => useWallTool.getState().setRecess(r.id)}
            className={cn('h-11 rounded-full px-4 text-[13px] font-medium', r.id === open?.id ? 'bg-ink-950 text-white' : 'border border-ink-200 text-ink-950', PRESS)}
          >
            {t('editor.wallTool.recess.n', { n: i + 1 })}
          </button>
        ))}
        <button
          type="button"
          data-testid="wall-recess-add"
          disabled={full}
          onClick={() => {
            const id = addRecess(zone.id);
            if (id) useWallTool.getState().setRecess(id);
          }}
          className={cn('h-11 rounded-full border border-dashed border-ink-300 px-4 text-[13px] font-medium text-emerald-700 disabled:opacity-50', PRESS)}
        >
          + {t('editor.wallTool.recess.add')}
        </button>
      </div>
      {recesses.length === 0 ? (
        <p className="mt-1 text-xs text-ink-700">{t('editor.wallTool.recess.hint')}</p>
      ) : (
        <>
          <div className="mt-3">
            <p id={`${ids}-lining`} className="mb-1.5 text-[13px] text-ink-700">{t('editor.wallTool.recess.lining')}</p>
            <ChipRadios
              labelledBy={`${ids}-lining`}
              value={String(lining)}
              options={RECESS_LINING_CM.map((cm) => ({ value: String(cm), label: t('editor.wallTool.cm', { cm }) }))}
              onChange={(v) => setRecessLining(zone.id, Number(v))}
            />
          </div>
          {open && (
            <div className="mt-3 space-y-1.5 rounded-xl bg-ink-50 p-2" data-testid="wall-recess-open">
              <CmStepper label={t('editor.wallTool.recess.from')} value={cmOf(open.from - zone.from)} testId="wall-recess-from" onStep={(d) => moveBy(['from', 'to'], d)} />
              <CmStepper label={t('editor.wallTool.recess.width')} value={cmOf(open.to - open.from)} testId="wall-recess-width" onStep={(d) => patch({ to: open.to + d / 100 })} />
              <CmStepper label={t('editor.wallTool.recess.bottom')} value={cmOf(open.bottom)} testId="wall-recess-bottom" onStep={(d) => moveBy(['bottom', 'top'], d)} />
              <CmStepper label={t('editor.wallTool.recess.height')} value={cmOf(open.top - open.bottom)} testId="wall-recess-height" onStep={(d) => patch({ top: open.top + d / 100 })} />
              <CmStepper
                label={t('editor.wallTool.recess.depth')}
                value={cmOf(open.depth)}
                step={1}
                testId="wall-recess-depth"
                onStep={(d) => patch({ depth: open.depth + d / 100 })}
              />
              <CmStepper label={t('editor.wallTool.recess.shelves')} value={open.shelves ?? 0} step={1} count testId="wall-recess-shelves" onStep={(d) => patch({ shelves: Math.min(WALL_TREATMENT_LIMITS.recessShelves, Math.max(0, (open.shelves ?? 0) + d)) })} />
              <RecessSwitch label={t('editor.wallTool.recess.led')} testId="wall-recess-led" on={open.led === true} onToggle={() => patch({ led: !open.led })} />
              {/* Flag off: a stored light still shows, so it can be turned off (the engine refuses some stored combinations). */}
              {(extras || open.ledSides) && (
                <RecessSwitch label={t('editor.wallTool.recess.ledSides')} testId="wall-recess-led-sides" on={open.ledSides === true} onToggle={() => patch({ ledSides: !open.ledSides })} />
              )}
              {/* No shelf, no shelf light; a stored one can still be turned off. */}
              {(extras || open.ledShelves) && (
                <RecessSwitch label={t('editor.wallTool.recess.ledShelves')} testId="wall-recess-led-shelves" on={open.ledShelves === true} disabled={!open.shelves && !open.ledShelves} title={!open.shelves && !open.ledShelves ? t('editor.issues.RECESS_SHELF_LED_NO_SHELVES') : undefined} onToggle={() => patch({ ledShelves: !open.ledShelves })} />
              )}
              {(extras || open.backGlow) && (
                <RecessSwitch label={t('editor.wallTool.recess.backGlow')} testId="wall-recess-back-glow" on={open.backGlow === true} onToggle={() => patch({ backGlow: !open.backGlow })} />
              )}
              <button
                type="button"
                data-testid="wall-recess-remove"
                onClick={() => {
                  if (removeRecess(zone.id, open.id)) useWallTool.getState().setRecess(null);
                }}
                className={cn('h-11 w-full rounded-full border border-ink-200 text-[13px] font-medium text-danger-600', PRESS)}
              >
                {t('editor.wallTool.recess.remove')}
              </button>
              <p className="text-[11px] text-ink-700">{t('editor.wallTool.recess.depthNote', { max: cmOf(recessMaxDepth(zone.protrusion ?? 0)) })}</p>
            </div>
          )}
        </>
      )}
    </fieldset>
  );
}

/** CV3-10-4: the parts of a "TV duvarı" (left panel, centre band, right panel) and "Hepsini sil". */
function GroupBar({ zone, group }: { zone: WallZone; group: readonly WallZone[] }) {
  const { t } = useTranslation();
  const centre = group.find((z) => z.panel?.style === 'SLAT') ?? group[0]!;
  const label = (z: WallZone, i: number) =>
    z.id === centre.id ? t('editor.wallTool.group.centre') : z.from < centre.from ? t('editor.wallTool.group.left') : z.from > centre.from ? t('editor.wallTool.group.right') : t('editor.wallTool.group.part', { n: i + 1 });
  return (
    <section className="mb-3 rounded-xl border border-ink-200 p-2" data-testid="wall-tool-group">
      <div className="flex flex-wrap gap-2" role="group" aria-label={t('editor.wallTool.group.title')}>
        {group.map((z, i) => (
          <button
            key={z.id}
            type="button"
            aria-pressed={z.id === zone.id}
            data-testid={`wall-part-${i + 1}`}
            onClick={() => useWallTool.getState().start(familyOfStyle(z.panel!.style), z.id)}
            className={cn('h-11 rounded-full px-4 text-[13px] font-medium', z.id === zone.id ? 'bg-ink-950 text-white' : 'border border-ink-200 text-ink-950', PRESS)}
          >
            {label(z, i)}
          </button>
        ))}
      </div>
      <p className="mt-1.5 text-xs text-ink-700">{t('editor.wallTool.group.unitNote')}</p>
      <button
        type="button"
        data-testid="wall-tool-remove-group"
        onClick={() => {
          if (removeGroup(zone.groupId!)) useWallTool.getState().setZone(null);
        }}
        className={cn('mt-1.5 h-11 rounded-full border border-ink-200 px-4 text-[13px] font-medium text-danger-600', PRESS)}
      >
        {t('editor.wallTool.group.removeAll')}
      </button>
    </section>
  );
}

export function WallToolSheet({ onClose }: { onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const family = useWallTool((s) => s.family);
  const zoneId = useWallTool((s) => s.zoneId);
  const picking = useWallTool((s) => s.picking);
  const notice = useWallTool((s) => s.notice);
  const preset = useWallTool((s) => s.preset);
  const room = useEditorStore((s) => s.room);
  const customStorage = useEditorStore((s) => s.customStorageEnabled);
  const storageStatus = useEditorStore((s) => s.storageCatalog.status);
  const loadLineCatalog = useEditorStore((s) => s.loadLineCatalog);
  const zones = useEditorStore((s) => s.scene?.designZones);
  const phone = !useMediaQuery('(min-width: 768px)');
  const ids = useId();
  useSheetHeightReport('wall-tool-sheet');

  const zone = useMemo(() => zones?.find((z): z is WallZone => z.id === zoneId && isDesignZoneOfKind(z, 'WALL_ZONE') && z.panel !== undefined), [zones, zoneId]);
  // An undone creation leaves the tool on no zone: back to the wall step.
  const step: 'wall' | 'edit' = zone && !picking ? 'edit' : 'wall';
  const group = useMemo(() => (zone?.groupId ? groupZonesOf(zones ?? [], zone.groupId) : []), [zones, zone]);
  // The TV duvarı preset builds a storage run: the storage line catalogue is read once the preset is chosen.
  useEffect(() => {
    if (preset === 'tv' && customStorage && storageStatus === 'idle') void loadLineCatalog(STORAGE_LINE_SLUG);
  }, [preset, customStorage, storageStatus, loadLineCatalog]);
  const wall = zone && room ? resolveWall(room, { wallId: zone.wallId }) : null;
  const wallIndex = wall?.index ?? -1;
  const ceiling = room?.ceilingHeight ?? 2.6;

  // The camera holds the treatment from the front, in the part of the canvas the sheet leaves free (on a new zone or a wall change).
  const frameKey = zone ? `${zone.groupId ?? zone.id}:${zone.wallId}` : null;
  useEffect(() => {
    if (!frameKey || !room) return;
    const timer = window.setTimeout(() => {
      // A "TV duvarı" is framed whole (its parts share the group id).
      const key = frameKey.split(':')[0];
      const parts = (useEditorStore.getState().scene?.designZones ?? []).filter((x): x is WallZone => (x.id === key || x.groupId === key) && isDesignZoneOfKind(x, 'WALL_ZONE'));
      const z = parts.length
        ? { ...parts[0]!, from: Math.min(...parts.map((p) => p.from)), to: Math.max(...parts.map((p) => p.to)), top: Math.max(...parts.map((p) => p.top ?? ceiling)), bottom: Math.min(...parts.map((p) => p.bottom ?? 0)) }
        : undefined;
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
    if (preset === 'tv') {
      const made = createTvWall(ref.wallId);
      if (made) useWallTool.setState({ family: 'lambri', zoneId: made.centreId, picking: false, recessId: null });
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
          <p className="mb-2 text-xs text-ink-700">{t(preset === 'tv' && !zone ? 'editor.wallTool.preset.tvHint' : 'editor.wallTool.pickHint')}</p>
          {!zone && customStorage && (
            <div className="mb-3" data-testid="wall-tool-preset">
              <p id={`${ids}-preset`} className={legendClass}>{t('editor.wallTool.preset.title')}</p>
              <ChipRadios<WallPreset>
                labelledBy={`${ids}-preset`}
                value={preset}
                options={[
                  { value: 'single', label: t(`editor.wallTool.preset.single.${family}`) },
                  { value: 'tv', label: t('editor.wallTool.preset.tv') },
                ]}
                onChange={(v) => useWallTool.getState().setPreset(v)}
              />
            </div>
          )}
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
    // "Boşluğu doldur": a TV duvarı part fills the stretch it stands in (its side of the unit), a single treatment the wall's longest one.
    const free = !room
      ? null
      : zone!.groupId
        ? (freeStretches(room, zones ?? [], zone!.wallId, [zone!.id]).find((f) => f.from <= zone!.from + 1e-6 && f.to >= zone!.to - 1e-6) ?? null)
        : defaultSpan(room, zones ?? [], zone!.wallId, zone!.id);
    const finishes = WALL_FINISHES[family].includes(panel.finish?.key ?? '') || !panel.finish ? WALL_FINISHES[family] : [...WALL_FINISHES[family], panel.finish.key];
    const metres = (m: number) => m.toLocaleString(i18n.language.startsWith('tr') ? 'tr-TR' : 'en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return (
      <>
        {noticeLine}
        {group.length > 1 && <GroupBar zone={zone!} group={group} />}
        <div className="flex items-center gap-2 rounded-xl bg-ink-50 px-3 py-1.5" data-testid="wall-tool-wall">
          <span className="min-w-0 flex-1 text-[13px] text-ink-950">
            {t('editor.kitchen.pick.wall', { n: wallIndex + 1 })} · {metres(length)} m
          </span>
          {/* A "TV duvarı" part stays on its group's wall (its TV unit and hub row are per wall). */}
          {!zone!.groupId && (
            <button type="button" onClick={() => useWallTool.getState().setPicking(true)} className={cn('h-11 rounded-full px-3 text-[13px] font-medium text-emerald-700', PRESS)}>
              {t('editor.wallTool.changeWall')}
            </button>
          )}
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

        {/* A raised band (the TV duvarı centre over the unit) keeps the height the preset gave it. */}
        {!(zone!.bottom ?? 0) && (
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
        )}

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

        <RecessEditor zone={zone!} />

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
    <Sheet title={group.length > 1 || (step === 'wall' && preset === 'tv' && !zone) ? t('editor.wallTool.preset.tv') : t(`editor.wallTool.family.${family}`)} onClose={onClose} modal={false} testId="wall-tool-sheet" halfRatio={HALF_RATIO}>
      {body()}
    </Sheet>
  );
}
