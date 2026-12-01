import { effectiveRoom, resolveWall, wallPanelDepth } from '@keyif/scene-engine';
import { isDesignZoneOfKind, WALL_TREATMENT_LIMITS, type DesignZone, type RoomDocument, type WallLedEdge, type WallPanel, type WallPanelStyle, type WallZone } from '@keyif/scene-schema';
import { useEditorStore } from '../editor.store';
import { WALL_FAMILY_STYLES, type WallFamily } from '../customDesignTypes';
import { commitLayer, newZoneId, zonesOf } from '../designZones/designZoneActions';
import { baseWallFinish, commitChecked, wallIndexOfId, type WallNotice } from '../designWalls/designWallActions';
import { openingRects, r2 } from '../designWalls/wallFrame';
import { WALL_PANEL_DEFAULT_KEY } from '../three/WallTreatmentZone';
import { useWallTool } from './wallTool.store';

/**
 * CV3-10-3 (spec §4.1): the commands of the wall panel tool. Every write is ONE `commitChecked` of the wall editor (one scene commit, one undo step,
 * the touched zone schema-parsed first, the 1 cm snap of `commitLayer`); a layer BLOCK keeps the zone and shows its text in the tool. The tool
 * writes a `WALL_ZONE` with a lining (`protrusion` = the panel's depth to the next cm; the user never sees "protrusion") and a `panel`.
 */
const ed = () => useEditorStore.getState();
const notify = (notice: WallNotice) => useWallTool.getState().setNotice(notice);

/** Half height ("Yarım boy") bounds and default, cm (spec §4.1: `top` 0.9-1.2 m). */
export const HALF_MIN_CM = 90;
export const HALF_MAX_CM = 120;
export const HALF_DEFAULT_CM = 100;
/** The shortest panel the tool lays (cm): a free stretch shorter than this is not offered. */
export const SPAN_MIN_CM = 20;

/** The finishes the tool offers per family (cabinet keys of the shared `grains` cache, so a lambri can match a wardrobe). */
export const WALL_FINISHES: Readonly<Record<WallFamily, readonly string[]>> = Object.freeze({
  lambri: ['front.oak-light', 'front.oak-dark', 'front.walnut', 'front.oak-grey', 'front.white-matt', 'front.anthracite-matt'],
  panel: ['front.white-matt', 'front.lake-white-silk', 'front.cream-matt', 'front.greige-matt', 'front.sage-matt', 'front.navy-matt', 'front.oak-light'],
});

export const familyOfStyle = (style: WallPanelStyle): WallFamily => ((WALL_FAMILY_STYLES.lambri as readonly string[]).includes(style) ? 'lambri' : 'panel');

/** The treated zones of the layer (a lining with a panel), in layer order. */
export const treatedZonesOf = (zones: readonly DesignZone[]): WallZone[] => zones.filter((z): z is WallZone => isDesignZoneOfKind(z, 'WALL_ZONE') && z.panel !== undefined);

/** The lining a panel sits on: its depth (back board + relief) up to the next cm, at least `panelMinLining`; a deeper lining (recesses, 10-4) is kept. */
export function liningFor(panel: WallPanel, current?: number, keepDeeper = false): number {
  const need = Math.max(WALL_TREATMENT_LIMITS.panelMinLining, wallPanelDepth(panel));
  const cm = Math.ceil(need * 100 - 1e-6) / 100;
  return keepDeeper && current !== undefined ? Math.max(cm, current) : cm;
}

/**
 * The span a new treatment takes on a wall: the longest stretch free of doors and windows (a lining over an opening is dropped by the engine)
 * and of the wall's other zones (no overlap). Null when nothing of `SPAN_MIN_CM` is left.
 */
export function defaultSpan(room: RoomDocument, zones: readonly DesignZone[], wallId: string, ignoreZoneId?: string): { from: number; to: number } | null {
  const ref = resolveWall(room, { wallId });
  if (!ref) return null;
  const length = ref.segment.length;
  const design = effectiveRoom(room, { designZones: zones as DesignZone[] });
  const blocks = [
    ...openingRects(design, ref.index).map((r) => [r.u0, r.u1] as const),
    ...zones.filter((z): z is WallZone => isDesignZoneOfKind(z, 'WALL_ZONE') && z.wallId === wallId && z.id !== ignoreZoneId).map((z) => [z.from, z.to] as const),
  ].sort((a, b) => a[0] - b[0]);
  let best: { from: number; to: number } | null = null;
  let cursor = 0;
  const consider = (from: number, to: number) => {
    const f = Math.ceil(from * 100 - 1e-6) / 100 + 0; // + 0: never -0
    const t = Math.floor(to * 100 + 1e-6) / 100;
    if (t - f >= SPAN_MIN_CM / 100 - 1e-6 && (!best || t - f > best.to - best.from)) best = { from: f, to: t };
  };
  for (const [a, b] of blocks) {
    consider(cursor, Math.min(a, length));
    cursor = Math.max(cursor, b);
  }
  consider(cursor, length);
  return best;
}

const zoneById = (zoneId: string): WallZone | undefined => zonesOf().find((z): z is WallZone => z.id === zoneId && isDesignZoneOfKind(z, 'WALL_ZONE'));

const patchTreatment = (zoneId: string, patch: (zone: WallZone) => WallZone | null): boolean => {
  const zones = zonesOf();
  const zone = zoneById(zoneId);
  const next = zone ? patch(zone) : null;
  if (!zone || !next) return false;
  return commitChecked(zones.map((z) => (z.id === zoneId ? next : z)), zoneId, notify);
};

/** A new treatment of `family` on `wallId`, full height, over the longest free stretch, in the family's first style and default finish. One commit. */
export function createTreatment(wallId: string, family: WallFamily): string | null {
  const { room } = ed();
  if (!room || wallIndexOfId(room, wallId) < 0) return null;
  const span = defaultSpan(room, zonesOf(), wallId);
  if (!span) {
    notify({ code: 'wallFull' });
    return null;
  }
  const style = WALL_FAMILY_STYLES[family][0];
  const panel: WallPanel = { style, finish: { key: WALL_PANEL_DEFAULT_KEY[style]! } };
  const id = newZoneId();
  const finish = baseWallFinish(wallIndexOfId(room, wallId));
  const zone = { id, kind: 'WALL_ZONE', wallId, ...span, protrusion: liningFor(panel), panel, ...(finish ? { finish } : {}) } as WallZone;
  notify(null);
  if (!commitChecked([...zonesOf(), zone], id, notify)) return null;
  return id;
}

/** "Duvarı değiştir": the same treatment on another wall, over that wall's longest free stretch. One commit. */
export function moveTreatment(zoneId: string, wallId: string): boolean {
  const { room } = ed();
  const zone = zoneById(zoneId);
  if (!room || !zone || wallIndexOfId(room, wallId) < 0) return false;
  if (zone.wallId === wallId) return false;
  const span = defaultSpan(room, zonesOf(), wallId, zoneId);
  if (!span) {
    notify({ code: 'wallFull' });
    return false;
  }
  const finish = baseWallFinish(wallIndexOfId(room, wallId));
  return patchTreatment(zoneId, (z) => ({ ...z, wallId, ...span, ...(finish ? { finish } : {}) }));
}

/** Span along the wall (cm from the wall start). */
export function setTreatmentSpan(zoneId: string, fromCm: number, toCm: number): boolean {
  const { room } = ed();
  const zone = zoneById(zoneId);
  if (!room || !zone) return false;
  const length = resolveWall(room, { wallId: zone.wallId })?.segment.length ?? Infinity;
  const from = r2(Math.max(0, fromCm / 100));
  const to = r2(Math.min(length, toCm / 100));
  if (to - from < SPAN_MIN_CM / 100 - 1e-6) {
    notify({ code: 'spanShort', params: { min: SPAN_MIN_CM } });
    return false;
  }
  return patchTreatment(zoneId, (z) => (z.from === from && z.to === to ? null : { ...z, from, to }));
}

/** Height: `null` = floor to ceiling, else half height up to `topCm` (90-120). The zone always starts at the floor in v1. */
export function setTreatmentHeight(zoneId: string, topCm: number | null): boolean {
  if (topCm !== null && !(topCm >= HALF_MIN_CM && topCm <= HALF_MAX_CM)) {
    notify({ code: 'halfRange', params: { min: HALF_MIN_CM, max: HALF_MAX_CM } });
    return false;
  }
  return patchTreatment(zoneId, (z) => {
    const { top: _top, bottom: _bottom, ...rest } = z;
    return topCm === null ? (rest as WallZone) : ({ ...rest, top: topCm / 100 } as WallZone);
  });
}

/** Style: the lining follows the new panel's depth; a finish that was the old style's default follows to the new one's. */
export function setTreatmentStyle(zoneId: string, style: WallPanelStyle): boolean {
  return patchTreatment(zoneId, (z) => {
    const panel = z.panel;
    if (!panel || panel.style === style) return null;
    const defaulted = !panel.finish || panel.finish.key === WALL_PANEL_DEFAULT_KEY[panel.style];
    const next: WallPanel = { ...panel, style, ...(defaulted ? { finish: { key: WALL_PANEL_DEFAULT_KEY[style]! } } : {}) };
    return { ...z, panel: next, protrusion: liningFor(next, z.protrusion, (z.recesses?.length ?? 0) > 0) };
  });
}

export const setTreatmentFinish = (zoneId: string, key: string): boolean =>
  patchTreatment(zoneId, (z) => (z.panel && z.panel.finish?.key !== key ? { ...z, panel: { ...z.panel, finish: { key } } } : null));

/** Hidden LED edge (3000 K only in v1, owner Q4); null removes the strip. */
export const setTreatmentLed = (zoneId: string, led: WallLedEdge | null): boolean =>
  patchTreatment(zoneId, (z) => {
    if (!z.panel || (z.panel.led ?? null) === led) return null;
    const { led: _old, ...rest } = z.panel;
    return { ...z, panel: led === null ? rest : { ...rest, led } };
  });

/** Removes the treatment (the whole zone). One commit. */
export function removeTreatment(zoneId: string): boolean {
  const zones = zonesOf();
  if (!zones.some((z) => z.id === zoneId)) return false;
  notify(null);
  return commitLayer(zones.filter((z) => z.id !== zoneId));
}
