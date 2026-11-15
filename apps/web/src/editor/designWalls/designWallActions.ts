import { designLayerIssues, designOf, effectiveRoom, nicheMax, type DesignLayerIssue, type WallThicknessProfile } from '@keyif/scene-engine';
import { DESIGN_LIMITS, DesignZoneSchema, isDesignZoneOfKind, type DesignZone, type Joinery, type MaterialRef, type NewWall, type RoomDocument, type Vec2, type WallZone } from '@keyif/scene-schema';
import { useEditorStore } from '../editor.store';
import { profiledRoomNow } from '../wallProfile.store';
import { surfaceRef } from '../surfaceProducts';
import { commitLayer, newZoneId, zonesOf } from '../designZones/designZoneActions';
import { useDesignWallEdit, type JoineryType } from './designWalls.store';
import { r2, type Rect } from './wallFrame';

/**
 * LV-8f-2/3 (spec §3): the commands of the wall editor. Every write is ONE `commitLayer` (one scene commit, one undo step, 1 cm snap and the
 * "no-op edit adds no history" rule of 8e). Before a commit the touched zone is parsed through the schema (bounds, bottom < top, lining xor niche):
 * a shape the API would reject on save never enters the undo history. LAYER rules (overlaps, openings, niche depth, new-wall clashes) follow the 8e
 * decision: the zone is KEPT and drawn red with its live text, the layer BLOCK stops the save.
 */
const ed = () => useEditorStore.getState();
const ui = () => useDesignWallEdit.getState();

/** Lining thickness (cm) and niche depth (cm) the schema accepts. */
export const LINING_MIN_CM = 1;
export const LINING_MAX_CM = 30;
export const NICHE_MIN_CM = 2;
export const NICHE_SCHEMA_MAX_CM = 25;
/** New wall thickness (cm) bounds the UI offers (the schema only needs a positive number). */
export const NEW_WALL_MIN_CM = 5;
export const NEW_WALL_MAX_CM = 40;
export const JOINERY_DEPTH_MIN_CM = 15;
export const JOINERY_DEPTH_MAX_CM = 80;
export const JOINERY_BASE_MAX_CM = 240;

export const JOINERY_PRESETS: Record<JoineryType, { depth: number; height: number; baseY: number }> = {
  'tv-unit': { depth: 0.4, height: 0.55, baseY: 0.3 },
  wardrobe: { depth: 0.6, height: 2.4, baseY: 0 },
  shelving: { depth: 0.3, height: 2.0, baseY: 0.2 },
  bench: { depth: 0.45, height: 0.45, baseY: 0 },
  custom: { depth: 0.4, height: 1.0, baseY: 0 },
};

// ───────────────────────────── wall ids ─────────────────────────────

/** The engine trusts wall ids only while they match the polygon edge for edge: a room without them (old scans) keys no wall zone (`WALL_IDS_MISSING` is a UI state). */
export const wallIdsReady = (room: Pick<RoomDocument, 'walls' | 'floorPolygon'> | null | undefined): boolean => Boolean(room?.walls && room.walls.length === room.floorPolygon.length);
export const wallIdOf = (room: Pick<RoomDocument, 'walls' | 'floorPolygon'>, index: number): string | undefined => (wallIdsReady(room) ? room.walls![index]?.id : undefined);
export const wallIndexOfId = (room: Pick<RoomDocument, 'walls' | 'floorPolygon'>, wallId: string): number => (wallIdsReady(room) ? room.walls!.findIndex((w) => w.id === wallId) : -1);

// ───────────────────────────── read side ─────────────────────────────

export const layerOf = (): readonly DesignZone[] => zonesOf();
export const wallZonesOf = (zones: readonly DesignZone[], wallId: string): WallZone[] => zones.filter((z): z is WallZone => isDesignZoneOfKind(z, 'WALL_ZONE') && z.wallId === wallId);
export const joineryOf = (zones: readonly DesignZone[], wallId: string): Joinery[] => zones.filter((z): z is Joinery => isDesignZoneOfKind(z, 'JOINERY') && z.wallId === wallId);
export const newWallsOf = (zones: readonly DesignZone[]): NewWall[] => zones.filter((z): z is NewWall => isDesignZoneOfKind(z, 'NEW_WALL'));

/** The first BLOCK code of a refusal as the notice the UI shows. */
const refusalOf = (issues: readonly DesignLayerIssue[]): { code: string; params?: Record<string, string | number> } => {
  const issue = issues.find((i) => i.severity === 'BLOCK') ?? issues[0];
  return issue ? { code: issue.code, ...(issue.details ? { params: issue.details } : {}) } : { code: 'DESIGN_ZONE_GEOMETRY' };
};

/** The layer's live issues for a candidate layer (the SAME computation the validation and the API run), under the room as it would be designed. */
export function issuesOfLayer(layer: readonly DesignZone[]): DesignLayerIssue[] {
  const { room, designZonesBaseline } = ed();
  if (!room || layer.length === 0) return [];
  return designLayerIssues(layer, designOf(effectiveRoom(profiledRoomNow(room), { designZones: layer as DesignZone[] })), designZonesBaseline ?? []);
}

/** The deepest niche (cm) of a wall: the engine's `nicheMax` (wall body less the back wall), shown next to the stepper. */
/** LV-8k-2: with the room's wall profile a shared wall's limit is 0.08 (its typed thickness is inactive there). */
export const nicheMaxCm = (room: RoomDocument, wallIndex: number, profile?: WallThicknessProfile | null): number => Math.round(nicheMax(room, wallIndex, profile) * 100);

// ───────────────────────────── write side ─────────────────────────────

/** Commits `next` when the touched zone passes the schema; a schema failure is refused with the notice (nothing enters the history). */
function commitChecked(next: readonly DesignZone[], touchedId: string): boolean {
  const zone = next.find((z) => z.id === touchedId);
  if (zone && !DesignZoneSchema.safeParse(zone).success) {
    ui().setNotice({ code: 'shape' });
    return false;
  }
  // A new layer over the caps would be refused by the API: refuse it before it enters the history.
  const count = (kind: string) => next.filter((z) => z.kind === kind).length;
  const was = (kind: string) => zonesOf().filter((z) => z.kind === kind).length;
  for (const [kind, cap] of [['WALL_ZONE', DESIGN_LIMITS.wallZones], ['NEW_WALL', DESIGN_LIMITS.newWalls], ['JOINERY', DESIGN_LIMITS.joinery]] as const)
    if (count(kind) > cap && count(kind) > was(kind)) {
      ui().setNotice({ code: 'DESIGN_ZONES_OVER_CAP', params: { limit: cap } });
      return false;
    }
  const changed = commitLayer(next);
  if (changed && zone) {
    // Live refusal: a layer BLOCK on the touched zone is shown at once (the zone stays, drawn red; the save is stopped by the same BLOCK).
    const blocked = issuesOfLayer(next).find((i) => i.severity === 'BLOCK' && (i.zoneIds.includes(touchedId) || i.details?.otherZoneId === touchedId));
    ui().setNotice(blocked ? refusalOf([blocked]) : null);
  }
  return changed;
}

/** Selecting a new item clears the notice of the previous action; the refusal of THIS creation must survive its own selection. */
function selectKeepingNotice(id: string): void {
  const notice = ui().notice;
  ui().select(id);
  if (notice) ui().setNotice(notice);
}

const patchZone = <K extends DesignZone>(zoneId: string, kind: K['kind'], patch: (zone: K) => K | null): boolean => {
  const zones = zonesOf();
  const zone = zones.find((z): z is K => z.id === zoneId && z.kind === kind);
  const next = zone ? patch(zone) : null;
  if (!zone || !next || next === zone) return false;
  return commitChecked(zones.map((z) => (z.id === zoneId ? next : z)), zoneId);
};

const without = <T extends object, K extends keyof T>(o: T, ...keys: K[]): Omit<T, K> => {
  const copy = { ...o };
  for (const k of keys) delete copy[k];
  return copy;
};

/** The wall's own finish as the starting finish of a new wall zone or new wall (a copy: nothing changes visibly or in price until the finish is chosen). */
export function baseWallFinish(wallIndex: number | null): MaterialRef | undefined {
  const scene = ed().scene;
  return scene ? { ...surfaceRef(scene, 'WALL', wallIndex ?? undefined) } : undefined;
}

/** The wall-zone fields for a rectangle: `top` only below the ceiling, `bottom` only above the floor (absent = the legacy shape). */
const heightFields = (rect: Rect, ceiling: number): { top?: number; bottom?: number } => ({
  ...(rect.y1 < ceiling - 1e-6 ? { top: r2(rect.y1) } : {}),
  ...(rect.y0 > 1e-6 ? { bottom: r2(rect.y0) } : {}),
});

/** Adds an accent panel on `wallId` over `rect` (wall frame) and selects it. An unbuildable one is refused with a notice. */
export function createWallZone(wallId: string, rect: Rect): string | null {
  const { room } = ed();
  if (!room || wallIndexOfId(room, wallId) < 0) return null;
  const id = newZoneId();
  const finish = baseWallFinish(wallIndexOfId(room, wallId));
  const zone = { id, kind: 'WALL_ZONE', wallId, from: r2(rect.u0), to: r2(rect.u1), ...heightFields(rect, room.ceilingHeight), ...(finish ? { finish } : {}) } as WallZone;
  if (!commitChecked([...zonesOf(), zone], id)) return null;
  selectKeepingNotice(id);
  return id;
}

/** A side or the body dragged: the zone's span and heights, one commit. 'unchanged' when the rounded rectangle is the stored one. */
export function setWallItemRect(zoneId: string, rect: Rect): 'committed' | 'unchanged' | 'reverted' {
  const { room } = ed();
  if (!room) return 'reverted';
  const zone = zonesOf().find((z) => z.id === zoneId);
  if (!zone) return 'reverted';
  if (isDesignZoneOfKind(zone, 'WALL_ZONE')) {
    const next: WallZone = { ...without(zone, 'top', 'bottom'), from: r2(rect.u0), to: r2(rect.u1), ...heightFields(rect, room.ceilingHeight) } as WallZone;
    return patchZone<WallZone>(zoneId, 'WALL_ZONE', () => next) ? 'committed' : ui().notice ? 'reverted' : 'unchanged';
  }
  if (isDesignZoneOfKind(zone, 'JOINERY')) {
    const height = r2(rect.y1 - rect.y0);
    const next: Joinery = { ...zone, from: r2(rect.u0), to: r2(rect.u1), baseY: r2(rect.y0), height };
    return patchZone<Joinery>(zoneId, 'JOINERY', () => next) ? 'committed' : ui().notice ? 'reverted' : 'unchanged';
  }
  return 'reverted';
}

export const setWallZoneFinish = (zoneId: string, material: MaterialRef): boolean => patchZone<WallZone>(zoneId, 'WALL_ZONE', (z) => ({ ...z, finish: { ...material } }));
export const setNewWallFinish = (zoneId: string, material: MaterialRef): boolean => patchZone<NewWall>(zoneId, 'NEW_WALL', (z) => ({ ...z, finish: { ...material } }));
/** Joinery takes a library key or a free colour only (a product finish is refused by the layer: unpriced, owner answer 2). */
export const setJoineryFinish = (zoneId: string, material: MaterialRef): boolean =>
  patchZone<Joinery>(zoneId, 'JOINERY', (z) => ({ ...z, finish: { key: material.key, ...(material.colorHex ? { colorHex: material.colorHex } : {}) } }));

export function renameDesignItem(zoneId: string, name: string): boolean {
  const zones = zonesOf();
  const zone = zones.find((z) => z.id === zoneId);
  if (!zone) return false;
  const trimmed = name.trim().slice(0, 40);
  const next = (trimmed ? { ...zone, name: trimmed } : without(zone as { name?: string }, 'name')) as DesignZone;
  return commitChecked(zones.map((z) => (z.id === zoneId ? next : z)), zoneId);
}

/** "Kalınlaştır": a lining of `cm` (1-30) that narrows the room by that much; null removes it. Clears a niche (the schema allows one of the two). */
export function setLining(zoneId: string, cm: number | null): boolean {
  if (cm !== null && !(cm >= LINING_MIN_CM && cm <= LINING_MAX_CM)) {
    ui().setNotice({ code: 'liningRange', params: { min: LINING_MIN_CM, max: LINING_MAX_CM } });
    return false;
  }
  return patchZone<WallZone>(zoneId, 'WALL_ZONE', (z) => {
    const base = without(z, 'protrusion', 'niche');
    return (cm === null ? base : { ...base, protrusion: cm / 100 }) as WallZone;
  });
}

/**
 * "Niş": a recess of `cm` (2 up to the schema's 25). A value over `nicheMax` (8 cm) is KEPT and shown red with the live text (the layer BLOCK
 * stops the save, and the shell draws it clamped), exactly as the 8e zones. Clears a lining.
 */
export function setNiche(zoneId: string, cm: number | null): boolean {
  if (cm !== null && !(cm >= NICHE_MIN_CM && cm <= NICHE_SCHEMA_MAX_CM)) {
    ui().setNotice({ code: 'nicheRange', params: { min: NICHE_MIN_CM, max: NICHE_SCHEMA_MAX_CM } });
    return false;
  }
  return patchZone<WallZone>(zoneId, 'WALL_ZONE', (z) => {
    const base = without(z, 'protrusion', 'niche');
    return (cm === null ? base : { ...base, niche: cm / 100 }) as WallZone;
  });
}

export function deleteDesignItem(zoneId: string): boolean {
  const zones = zonesOf();
  if (!zones.some((z) => z.id === zoneId)) return false;
  const ok = commitLayer(zones.filter((z) => z.id !== zoneId));
  if (ok && ui().selectedId === zoneId) ui().select(null);
  return ok;
}

// ───────────────────────────── new wall ─────────────────────────────

/**
 * A new wall between two points (room metres): its centre line runs through both, `thickness` metres thick, full height or hanging `dropCm` from the
 * ceiling. The rotation convention is the engine's (`atan2(-dz, dx)`, the same as a lining structure), so `structureCorners` puts both points on the
 * centre line. Refused without a notice when the two points coincide to the cm.
 */
export function newWallBetween(a: Vec2, b: Vec2, thickness: number): Omit<NewWall, 'id' | 'kind'> | null {
  const dx = b[0] - a[0];
  const dz = b[1] - a[1];
  const length = Math.hypot(dx, dz);
  if (length < 0.1) return null;
  return { x: r2((a[0] + b[0]) / 2), z: r2((a[1] + b[1]) / 2), width: r2(length), depth: r2(thickness), rotationY: Math.atan2(-dz, dx) };
}

export function createNewWall(a: Vec2, b: Vec2, thickness: number, dropM?: number): string | null {
  const geometry = newWallBetween(a, b, thickness);
  if (!geometry) {
    ui().setNotice({ code: 'wallTooShort' });
    return null;
  }
  const id = newZoneId();
  const finish = baseWallFinish(null);
  const zone = { id, kind: 'NEW_WALL', ...geometry, ...(dropM !== undefined ? { drop: r2(dropM) } : {}), ...(finish ? { finish } : {}) } as NewWall;
  if (!commitChecked([...zonesOf(), zone], id)) return null;
  selectKeepingNotice(id);
  return id;
}

/** Thickness (cm) and hanging drop (cm, null = full height) of a new wall: one commit. */
export function setNewWallSize(zoneId: string, patch: { thicknessCm?: number; dropCm?: number | null }): boolean {
  if (patch.thicknessCm !== undefined && !(patch.thicknessCm >= NEW_WALL_MIN_CM && patch.thicknessCm <= NEW_WALL_MAX_CM)) {
    ui().setNotice({ code: 'thicknessRange', params: { min: NEW_WALL_MIN_CM, max: NEW_WALL_MAX_CM } });
    return false;
  }
  return patchZone<NewWall>(zoneId, 'NEW_WALL', (z) => {
    let next: NewWall = z;
    if (patch.thicknessCm !== undefined) next = { ...next, depth: patch.thicknessCm / 100 };
    if (patch.dropCm !== undefined) next = patch.dropCm === null ? (without(next, 'drop') as NewWall) : { ...next, drop: patch.dropCm / 100 };
    return next;
  });
}

// ───────────────────────────── joinery ─────────────────────────────

/** A box of `type` on `wallId` between `from` and `to` along it (the preset's depth, height and base height; the height capped under the ceiling). */
export function createJoinery(wallId: string, from: number, to: number, type: JoineryType): string | null {
  const { room } = ed();
  if (!room || wallIndexOfId(room, wallId) < 0) return null;
  const p = JOINERY_PRESETS[type];
  const height = r2(Math.min(p.height, Math.max(0.2, room.ceilingHeight - p.baseY)));
  const id = newZoneId();
  const zone = { id, kind: 'JOINERY', wallId, from: r2(from), to: r2(to), depth: p.depth, height, baseY: p.baseY, type } as Joinery;
  if (!commitChecked([...zonesOf(), zone], id)) return null;
  selectKeepingNotice(id);
  return id;
}

/** Depth, height and base height (cm) of a box; a preset change (`type`) keeps the typed sizes. */
export function setJoinerySize(zoneId: string, patch: { depthCm?: number; heightCm?: number; baseCm?: number; type?: JoineryType }): boolean {
  const { room } = ed();
  if (patch.depthCm !== undefined && !(patch.depthCm >= JOINERY_DEPTH_MIN_CM && patch.depthCm <= JOINERY_DEPTH_MAX_CM)) {
    ui().setNotice({ code: 'depthRange', params: { min: JOINERY_DEPTH_MIN_CM, max: JOINERY_DEPTH_MAX_CM } });
    return false;
  }
  if (patch.baseCm !== undefined && !(patch.baseCm >= 0 && patch.baseCm <= JOINERY_BASE_MAX_CM)) {
    ui().setNotice({ code: 'baseRange', params: { min: 0, max: JOINERY_BASE_MAX_CM } });
    return false;
  }
  if (patch.heightCm !== undefined && !(patch.heightCm >= 20 && patch.heightCm <= Math.round((room?.ceilingHeight ?? 10) * 100))) {
    ui().setNotice({ code: 'heightRange', params: { min: 20, max: Math.round((room?.ceilingHeight ?? 10) * 100) } });
    return false;
  }
  return patchZone<Joinery>(zoneId, 'JOINERY', (z) => ({
    ...z,
    ...(patch.depthCm !== undefined ? { depth: patch.depthCm / 100 } : {}),
    ...(patch.heightCm !== undefined ? { height: patch.heightCm / 100 } : {}),
    ...(patch.baseCm !== undefined ? { baseY: patch.baseCm / 100 } : {}),
    ...(patch.type !== undefined ? { type: patch.type } : {}),
  }));
}

/** A preset row pick (spec §3.2): the type AND its depth, height and base height (the height capped under the ceiling), one commit. */
export function applyJoineryPreset(zoneId: string, type: JoineryType): boolean {
  const { room } = ed();
  if (!room) return false;
  const p = JOINERY_PRESETS[type];
  const height = r2(Math.min(p.height, Math.max(0.2, room.ceilingHeight - p.baseY)));
  return patchZone<Joinery>(zoneId, 'JOINERY', (z) => ({ ...z, type, depth: p.depth, height, baseY: p.baseY }));
}

/** Keyboard nudge of a selected wall zone or box: its span (and height) by 1 cm (Alt 5, Shift 10). Each nudge is its own undo step. */
export function nudgeWallItem(zoneId: string, rect: Rect, arrow: 'ArrowLeft' | 'ArrowRight' | 'ArrowUp' | 'ArrowDown', mods: { shift: boolean; alt: boolean }, limits: { length: number; height: number }): boolean {
  const step = mods.shift ? 0.1 : mods.alt ? 0.05 : 0.01;
  const du = arrow === 'ArrowLeft' ? -step : arrow === 'ArrowRight' ? step : 0;
  const dy = arrow === 'ArrowDown' ? -step : arrow === 'ArrowUp' ? step : 0;
  const w = rect.u1 - rect.u0;
  const h = rect.y1 - rect.y0;
  const u0 = Math.max(0, Math.min(limits.length - w, rect.u0 + du));
  const y0 = Math.max(0, Math.min(limits.height - h, rect.y0 + dy));
  return setWallItemRect(zoneId, { u0: r2(u0), u1: r2(u0 + w), y0: r2(y0), y1: r2(y0 + h) }) === 'committed';
}

