import {
  addZone,
  designLayerIssues,
  designOf,
  editZone,
  editZoneVertex,
  effectiveRoom,
  floorElevationAt,
  polygonArea,
  relevelUnderZoneChange,
  snapDesignZones,
  zoneSplit,
  type DesignLayerIssue,
  type DragOptions,
  type EditableZone,
  type Handle,
  type ZoneEditResult,
  type ZoneVertexOp,
} from '@keyif/scene-engine';
import { isDesignZoneOfKind, type DesignZone, type MaterialRef, type Vec2 } from '@keyif/scene-schema';
import { dimsOf, recessRootGeometryMapOf, useEditorStore } from '../editor.store';
import { profiledRoomNow } from '../wallProfile.store';
import { surfaceRef } from '../surfaceProducts';
import { useDesignZoneEdit, type ZoneSurface } from './designZones.store';

/**
 * LV-8e-3 (spec §1.1): the commands of the zone editor. Every write is ONE `commit()` of the editor store (one undo step): the layer is replaced,
 * snapped to 1 cm as the API does on save, and the floor items the user's own zone edit lifts or lowers are re-levelled in the SAME commit
 * (`relevelUnderZoneChange`; a plain `commit()` only derives run poses). No command runs inside a pointer-move handler.
 *
 * Raw room versus effective room: `addZone` / `editZone` / `relevelUnderZoneChange` take the RAW room (they apply the layer themselves);
 * `zoneNetArea` / `zonePaintSuggestion` take the EFFECTIVE one.
 */
/** Schema bounds of one zone (`FloorZoneSchema` / `CeilingZoneSchema`). */
export const MAX_ZONE_VERTICES = 32;
export const MAX_ZONE_HOLES = 8;
const ed = () => useEditorStore.getState();
const ui = () => useDesignZoneEdit.getState();

export const zonesOf = (): readonly DesignZone[] => ed().scene?.designZones ?? [];
export const isSurfaceZone = (zone: DesignZone, surface: ZoneSurface): zone is EditableZone => zone.kind === (surface === 'FLOOR' ? 'FLOOR_ZONE' : 'CEILING_ZONE');
export const zonesOfSurface = (zones: readonly DesignZone[], surface: ZoneSurface): EditableZone[] => zones.filter((z): z is EditableZone => isSurfaceZone(z, surface));

let counter = 0;
/** A zone id: schema-valid (`[A-Za-z0-9_-]{1,64}`), unique within the layer. */
export function newZoneId(existing: readonly DesignZone[] = zonesOf()): string {
  const taken = new Set(existing.map((z) => z.id));
  for (;;) {
    const id = `z${Date.now().toString(36)}${(counter++).toString(36)}${Math.random().toString(36).slice(2, 5)}`;
    if (!taken.has(id)) return id;
  }
}

/** The first BLOCK code of a refusal (or the generic shape code) as the notice the UI shows. */
function refusal(issues: readonly DesignLayerIssue[]): { code: string; params?: Record<string, string | number> } {
  const issue = issues.find((i) => i.severity === 'BLOCK') ?? issues[0];
  return issue ? { code: issue.code, ...(issue.details ? { params: issue.details } : {}) } : { code: 'DESIGN_ZONE_GEOMETRY' };
}

/**
 * Replaces the design layer in ONE commit and re-levels the floor items under a changed rise in the same commit. Returns whether the scene changed.
 * An empty layer removes the key (a design that never had zones stays byte-identical).
 */
export function commitLayer(next: readonly DesignZone[]): boolean {
  const state = ed();
  const { room, scene, products } = state;
  if (!room || !scene) return false;
  // A zone over the schema's cap would be refused by the API on save: refuse it here, before it enters the undo history.
  const big = next.find((z) => (z.kind === 'FLOOR_ZONE' || z.kind === 'CEILING_ZONE') && ((z as EditableZone).polygon.length > MAX_ZONE_VERTICES || ((z as EditableZone).holes?.length ?? 0) > MAX_ZONE_HOLES || (z as EditableZone).holes?.some((h) => h.length > MAX_ZONE_VERTICES)));
  if (big) {
    ui().setNotice({ code: 'vertexCap', params: { max: MAX_ZONE_VERTICES } });
    return false;
  }
  if (next.length === 0 && !scene.designZones) return false;
  const snapped = (snapDesignZones(next, room.floorPolygon, room.walls) ?? []) as DesignZone[];
  // An edit that changes nothing (same level typed again, same finish picked, a blur on an untouched field) makes no history entry.
  if (JSON.stringify(snapped) === JSON.stringify(scene.designZones ?? [])) return false;
  let result = { count: 0, skipped: 0 };
  state.commit((s) => {
    let layered: typeof s;
    if (snapped.length > 0) layered = { ...s, designZones: snapped };
    else {
      const { designZones: _removed, ...rest } = s;
      layered = rest as typeof s;
    }
    const relevelled = relevelUnderZoneChange(room, s, layered, { dims: dimsOf(products), rootGeometry: recessRootGeometryMapOf(products) });
    result = { count: relevelled.count, skipped: relevelled.skippedOffLevel };
    return relevelled.scene;
  });
  const changed = ed().scene !== scene;
  if (changed) ui().setRelevel(result.count > 0 || result.skipped > 0 ? result : null);
  return changed;
}

const refuse = (r: Extract<ZoneEditResult, { ok: false }>): false => {
  ui().setNotice(refusal(r.issues));
  return false;
};

// ───────────────────────────── create ─────────────────────────────

/** The base finish a new zone starts with: the surface's own (a copy, so the zone changes nothing visible or priced until its finish is chosen). */
export function baseFinishOf(surface: ZoneSurface): MaterialRef | undefined {
  const scene = ed().scene;
  return scene ? { ...surfaceRef(scene, surface) } : undefined;
}

const zoneOf = (surface: ZoneSurface, id: string, polygon: Vec2[], extra: Partial<EditableZone> = {}): EditableZone | null => {
  const finish = baseFinishOf(surface);
  if (!finish) return null;
  return { id, kind: surface === 'FLOOR' ? 'FLOOR_ZONE' : 'CEILING_ZONE', polygon, finish, ...extra } as EditableZone;
};

/** Adds a zone drawn as `polygon` (room metres, cm-rounded by the caller) and selects it; an unbuildable shape is refused with a notice. */
export function createZone(surface: ZoneSurface, polygon: Vec2[]): string | null {
  const room = ed().room;
  const zone = zoneOf(surface, newZoneId(), polygon);
  if (!room || !zone) return null;
  const r = addZone(room, zonesOf(), zone);
  if (!r.ok) {
    refuse(r);
    return null;
  }
  if (!commitLayer(r.zones)) return null;
  ui().select(zone.id);
  return zone.id;
}

/** The corners of a rectangle drawn between two points (cm-rounded, counter-clockwise on the plan). */
export function rectPolygon(a: Vec2, b: Vec2): Vec2[] {
  const r = (v: number) => Math.round(v * 100) / 100;
  const [x0, x1] = [r(Math.min(a[0], b[0])), r(Math.max(a[0], b[0]))];
  const [z0, z1] = [r(Math.min(a[1], b[1])), r(Math.max(a[1], b[1]))];
  return [[x0, z0], [x1, z0], [x1, z1], [x0, z1]];
}

/**
 * "Çizgiyle böl": `zoneId` null = the whole surface (the chosen `side` becomes a zone); a zone = both pieces replace it (the first keeps its id,
 * both keep the finish and the level). One commit. Returns the new selection.
 */
export function splitSurface(surface: ZoneSurface, zoneId: string | null, line: { a: Vec2; b: Vec2 }, side: 'first' | 'second'): string | null {
  const room = ed().room;
  if (!room) return null;
  const zones = zonesOf();
  const source = zoneId ? zonesOfSurface(zones, surface).find((z) => z.id === zoneId) : undefined;
  if (zoneId && !source) return null;
  const split = zoneSplit(source ?? { polygon: room.floorPolygon }, line);
  if (!split.ok) {
    ui().setNotice({ code: `split.${split.reason}` });
    return null;
  }
  let layer: readonly DesignZone[];
  let selected: string;
  const piece = (id: string, p: { polygon: Vec2[]; holes: Vec2[][] }, base: Partial<EditableZone>): EditableZone | null =>
    zoneOf(surface, id, p.polygon, { ...base, ...(p.holes.length ? { holes: p.holes } : {}) } as Partial<EditableZone>);
  if (source) {
    const rest = zones.filter((z) => z.id !== source.id);
    const { holes: _h, polygon: _p, ...carry } = source as EditableZone & { holes?: unknown };
    const first = piece(source.id, split.first, carry as Partial<EditableZone>);
    const secondId = newZoneId(zones);
    const second = piece(secondId, split.second, { ...(carry as Partial<EditableZone>), ...(source.name ? { name: `${source.name} 2`.slice(0, 40) } : {}), id: secondId } as Partial<EditableZone>);
    if (!first || !second) return null;
    const a = addZone(room, rest, { ...first, finish: source.finish ?? first.finish } as EditableZone);
    if (!a.ok) {
      refuse(a);
      return null;
    }
    const b = addZone(room, a.zones, { ...second, finish: source.finish ?? second.finish } as EditableZone);
    if (!b.ok) {
      refuse(b);
      return null;
    }
    layer = b.zones;
    selected = source.id;
  } else {
    const chosen = piece(newZoneId(zones), side === 'first' ? split.first : split.second, {});
    if (!chosen) return null;
    const r = addZone(room, zones, chosen);
    if (!r.ok) {
      refuse(r);
      return null;
    }
    layer = r.zones;
    selected = chosen.id;
  }
  if (!commitLayer(layer)) return null;
  ui().select(selected);
  return selected;
}

// ───────────────────────────── edit ─────────────────────────────

/** A drag released at `point`: the layer rules run once (`editZone`), one commit. An unbuildable drag reverts with its notice. */
export function releaseZoneDrag(zoneId: string, handle: Handle, point: Vec2, opts: DragOptions): 'committed' | 'reverted' | 'unchanged' {
  const room = ed().room;
  if (!room) return 'reverted';
  const r = editZone(room, zonesOf(), zoneId, handle, point, opts);
  if (!r.ok) {
    refuse(r);
    return 'reverted';
  }
  if (!r.changed) return 'unchanged';
  return commitLayer(r.zones) ? 'committed' : 'unchanged';
}

/** 8b keyboard nudge: a corner / vertex one step (1 cm, Alt 5 cm, Shift 10 cm). Every nudge is its own undo step (the scene history has no coalescing). */
export function nudgeZoneHandle(zoneId: string, handle: Handle, from: Vec2, arrow: 'ArrowLeft' | 'ArrowRight' | 'ArrowUp' | 'ArrowDown', mods: { shift: boolean; alt: boolean }): boolean {
  if (handle.type !== 'vertex' && handle.type !== 'corner') return false;
  const step = mods.shift ? 0.1 : mods.alt ? 0.05 : 0.01;
  const lat = (v: number) => Math.round(v * 100) / 100;
  const delta: Vec2 = arrow === 'ArrowLeft' ? [-step, 0] : arrow === 'ArrowRight' ? [step, 0] : arrow === 'ArrowUp' ? [0, -step] : [0, step];
  return releaseZoneDrag(zoneId, handle, [lat(lat(from[0]) + delta[0]), lat(lat(from[1]) + delta[1])], { snap: false }) === 'committed';
}

export function zoneVertexCommand(zoneId: string, op: ZoneVertexOp): boolean {
  const room = ed().room;
  if (!room) return false;
  const r = editZoneVertex(room, zonesOf(), zoneId, op);
  if (!r.ok) return refuse(r);
  return r.changed ? commitLayer(r.zones) : false;
}

export function deleteZone(zoneId: string): boolean {
  const zones = zonesOf();
  if (!zones.some((z) => z.id === zoneId)) return false;
  const ok = commitLayer(zones.filter((z) => z.id !== zoneId));
  if (ok && ui().selectedId === zoneId) ui().select(null);
  return ok;
}

const patchZone = (zoneId: string, patch: (zone: EditableZone) => EditableZone | null): boolean => {
  const zones = zonesOf();
  const zone = zones.find((z): z is EditableZone => z.id === zoneId && (z.kind === 'FLOOR_ZONE' || z.kind === 'CEILING_ZONE'));
  const next = zone ? patch(zone) : null;
  if (!zone || !next || next === zone) return false;
  return commitLayer(zones.map((z) => (z.id === zoneId ? next : z)));
};

/** The finish chooser's pick (library key, catalogue product or free colour, or the paint swap "Bunu satın al"): one commit, one undo step. */
export const setZoneFinish = (zoneId: string, material: MaterialRef): boolean => patchZone(zoneId, (z) => ({ ...z, finish: { ...material } }) as EditableZone);

export const renameZone = (zoneId: string, name: string): boolean =>
  patchZone(zoneId, (z) => {
    const { name: _old, ...rest } = z as EditableZone & { name?: string };
    const trimmed = name.trim().slice(0, 40);
    return (trimmed ? { ...rest, name: trimmed } : rest) as EditableZone;
  });

/** A point inside a (possibly concave) polygon: the centroid when it lies inside, else the midpoint of a horizontal chord through the centroid's row. */
function pointInside(ring: readonly Vec2[]): Vec2 {
  const inside = (x: number, z: number) => {
    let c = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, zi] = ring[i]!;
      const [xj, zj] = ring[j]!;
      if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) c = !c;
    }
    return c;
  };
  const cx = ring.reduce((a, p) => a + p[0], 0) / ring.length;
  const cz = ring.reduce((a, p) => a + p[1], 0) / ring.length;
  if (inside(cx, cz)) return [cx, cz];
  const xs: number[] = [];
  for (let i = 0; i < ring.length; i++) {
    const [x0, z0] = ring[i]!;
    const [x1, z1] = ring[(i + 1) % ring.length]!;
    if (z0 > cz !== z1 > cz) xs.push(x0 + ((cz - z0) / (z1 - z0)) * (x1 - x0));
  }
  xs.sort((a, b) => a - b);
  return xs.length >= 2 ? [(xs[0]! + xs[1]!) / 2, cz] : [cx, cz];
}

/** The floor level under a zone's centre WITHOUT the zone itself (0 on the base floor), for "relative rise entered, absolute level shown". */
export function levelUnderZone(zoneId: string): number {
  const { room, scene } = ed();
  if (!room || !scene) return 0;
  const zone = zonesOf().find((z) => z.id === zoneId);
  if (!zone || !isDesignZoneOfKind(zone, 'FLOOR_ZONE')) return 0;
  const others = zonesOf().filter((z) => z.id !== zoneId);
  const below = effectiveRoom(room, { ...scene, designZones: others });
  const [px, pz] = pointInside(zone.polygon as Vec2[]);
  return floorElevationAt(below, px, pz);
}

/**
 * Level of a floor zone: `riseCm` null = a finish only; otherwise a designed rise of `riseCm` ABOVE the level under the zone (absolute = under + rise,
 * 2..60 cm). The re-level of floor items runs in the same commit (`commitLayer`).
 */
export function setZoneLevel(zoneId: string, riseCm: number | null): boolean {
  if (riseCm === null) {
    return patchZone(zoneId, (z) => {
      const { elevation: _e, ...rest } = z as EditableZone & { elevation?: number };
      return rest as EditableZone;
    });
  }
  const absolute = Math.round((levelUnderZone(zoneId) + riseCm / 100) * 100) / 100;
  if (!Number.isFinite(absolute) || absolute < 0.02 || absolute > 0.6) {
    ui().setNotice({ code: 'levelRange' });
    return false;
  }
  return patchZone(zoneId, (z) => (isDesignZoneOfKind(z, 'FLOOR_ZONE') ? ({ ...z, elevation: absolute } as EditableZone) : null));
}

// ───────────────────────────── read side ─────────────────────────────

/** The layer's live issues (the SAME computation the editor's validation and the API run), for the panel's red text. */
export function layerIssuesNow(): DesignLayerIssue[] {
  const { room, scene, designZonesBaseline } = ed();
  if (!room || !scene?.designZones?.length) return [];
  const eff = effectiveRoom(profiledRoomNow(room), scene); // LV-8k-2: under the wall profile
  return designLayerIssues(scene.designZones, designOf(eff), designZonesBaseline ?? []);
}

/** Net area (m2) a zone covers, exact (what pricing uses); `undefined` when the zone was dropped by a conflict. */
export { zoneNetArea } from '@keyif/scene-engine';
export const roomFloorArea = (): number => {
  const room = ed().room;
  return room ? polygonArea(room.floorPolygon) : 0;
};
