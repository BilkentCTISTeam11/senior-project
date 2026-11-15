import { designLayerIssues, designOf, effectiveRoom, type DesignLayerIssue } from '@keyif/scene-engine';
import { CEILING_OPENING_LIMITS, isDesignZoneOfKind, type CeilingOpening, type DesignZone } from '@keyif/scene-schema';
import { useEditorStore } from '../editor.store';
import { profiledRoomNow } from '../wallProfile.store';
import { commitLayer, newZoneId, zonesOf } from '../designZones/designZoneActions';
import type { ZoneNotice } from '../designZones/designZones.store';
import { alignedRotation, normRotation, r2, type OpeningRectLike } from './openingGeometry';
import { useDesignOpeningEdit } from './designOpenings.store';

/**
 * LV-8g-2: the commands of the skylight editor. Every write is ONE `commitLayer()` of the 8e zone actions (one scene `commit()` = one undo step, the layer
 * snapped to 1 cm as the API does on save). The rules are the engine's: a candidate layer is resolved (`resolveDesign` through `effectiveRoom`) and
 * `designLayerIssues` names what refuses it (`CEILING_OPENING_*`, `DESIGN_ZONE_OUTSIDE_ROOM`, `DESIGN_ZONE_GEOMETRY`, caps), with the API's `ceilingExposure`
 * hint as the `env`. Items near the opening (`CEILING_OPENING_ITEM`) and a stair above are the editor validation's and the server's rules, shown after the commit.
 */
const ed = () => useEditorStore.getState();
const ui = () => useDesignOpeningEdit.getState();
const L = CEILING_OPENING_LIMITS;

export const openingsOf = (zones: readonly DesignZone[] = zonesOf()): CeilingOpening[] => zones.filter((z): z is CeilingOpening => isDesignZoneOfKind(z, 'CEILING_OPENING'));
export const DEFAULT_WELL_DEPTH = 0.3;
export const DEFAULT_SIDE = 1;

/** The first BLOCK of `issues` that concerns zone `id` (or the whole layer) as the notice the UI shows. */
export function firstRefusal(issues: readonly DesignLayerIssue[], id: string): ZoneNotice | null {
  const hit = issues.find((i) => i.severity === 'BLOCK' && (i.zoneIds.includes(id) || i.details?.otherZoneId === id || i.zoneIds.length === 0));
  return hit ? { code: hit.code, ...(hit.details ? { params: hit.details } : {}) } : null;
}

/** The layer rules for the layer `next` (the engine's, with the exposure hint): the refusal naming `id`, or null when it can be committed. */
export function layerRefusal(next: readonly DesignZone[], id: string): ZoneNotice | null {
  const { room, designZonesBaseline, ceilingExposure } = ed();
  if (!room) return { code: 'DESIGN_ZONE_GEOMETRY' };
  const design = designOf(effectiveRoom(profiledRoomNow(room), { designZones: next as DesignZone[] })); // LV-8k-2: under the wall profile
  const issues = designLayerIssues(next, design, designZonesBaseline ?? [], ceilingExposure ? { exposure: ceilingExposure } : undefined);
  const refusal = firstRefusal(issues, id);
  if (refusal) return refusal;
  // An opening the layer drops silently (no conflict entry) must not be committed either.
  return openingsOf(next).some((o) => o.id === id) && !design.ceilingOpenings.some((o) => o.id === id) ? { code: 'DESIGN_ZONE_GEOMETRY' } : null;
}

/** The layer with opening `id` replaced by `rect` merged over it (or appended when `id` is not in the layer yet). */
export function withOpening(zones: readonly DesignZone[], opening: CeilingOpening): DesignZone[] {
  return zones.some((z) => z.id === opening.id) ? zones.map((z) => (z.id === opening.id ? opening : z)) : [...zones, opening];
}

const snapMetres = (n: number): number => r2(n);

/** Commit `next` (the candidate layer) when the engine accepts it; otherwise show the refusal and change nothing. */
function commitChecked(next: readonly DesignZone[], id: string): boolean {
  const refusal = layerRefusal(next, id);
  if (refusal) {
    ui().setNotice(refusal);
    return false;
  }
  ui().setNotice(null);
  return commitLayer(next);
}

/** Adds a skylight of `width x depth` centred at (`x`, `z`); a refused shape shows its engine code and nothing is stored. Returns the new id. */
export function createOpening(x: number, z: number, width = DEFAULT_SIDE, depth = DEFAULT_SIDE): string | null {
  if (!ed().room) return null;
  const opening: CeilingOpening = {
    id: newZoneId(),
    kind: 'CEILING_OPENING',
    x: snapMetres(x),
    z: snapMetres(z),
    width: snapMetres(width),
    depth: snapMetres(depth),
    rotationY: 0,
    wellDepth: DEFAULT_WELL_DEPTH,
    host: 'ROOF',
  } as CeilingOpening;
  if (width < L.minSide - 1e-9 || depth < L.minSide - 1e-9 || width > L.maxSide + 1e-9 || depth > L.maxSide + 1e-9) {
    ui().setNotice({ code: 'skylightRange', params: { min: Math.round(L.minSide * 100), max: Math.round(L.maxSide * 100) } });
    return null;
  }
  if (!commitChecked([...zonesOf(), opening], opening.id)) return null;
  ui().select(opening.id);
  return opening.id;
}

/** The release of a move / resize / rotate gesture: the candidate rectangle through the layer rules once, one commit. */
export function releaseOpening(id: string, rect: OpeningRectLike): 'committed' | 'reverted' | 'unchanged' {
  const current = openingsOf().find((o) => o.id === id);
  if (!current) return 'reverted';
  const next: CeilingOpening = { ...current, x: snapMetres(rect.x), z: snapMetres(rect.z), width: snapMetres(rect.width), depth: snapMetres(rect.depth), rotationY: rect.rotationY };
  if (JSON.stringify(next) === JSON.stringify(current)) return 'unchanged';
  return commitChecked(withOpening(zonesOf(), next), id) ? 'committed' : 'reverted';
}

const patch = (id: string, change: (o: CeilingOpening) => CeilingOpening | null): boolean => {
  const o = openingsOf().find((z) => z.id === id);
  const next = o ? change(o) : null;
  if (!o || !next || JSON.stringify(next) === JSON.stringify(o)) return false;
  return commitChecked(withOpening(zonesOf(), next), id);
};

/** Typed size in cm (centre and rotation kept). Out of 30-300 cm: the range text, nothing stored. */
export function setOpeningSize(id: string, widthCm: number, depthCm: number): boolean {
  const ok = (cm: number) => Number.isFinite(cm) && cm >= L.minSide * 100 - 1e-9 && cm <= L.maxSide * 100 + 1e-9;
  if (!ok(widthCm) || !ok(depthCm)) {
    ui().setNotice({ code: 'skylightRange', params: { min: Math.round(L.minSide * 100), max: Math.round(L.maxSide * 100) } });
    return false;
  }
  return patch(id, (o) => ({ ...o, width: r2(widthCm / 100), depth: r2(depthCm / 100) }));
}

/** Well depth (extra glass height above the slab top) in cm, 0-100. */
export function setWellDepth(id: string, cm: number): boolean {
  if (!Number.isFinite(cm) || cm < 0 || cm > 100) {
    ui().setNotice({ code: 'skylightWell' });
    return false;
  }
  return patch(id, (o) => ({ ...o, wellDepth: r2(cm / 100) }));
}

/** Splay (how much wider the well is at the top on every side) in cm, 0-100; 0 removes the key (a vertical shaft). */
export function setSplay(id: string, cm: number): boolean {
  if (!Number.isFinite(cm) || cm < 0 || cm > 100) {
    ui().setNotice({ code: 'skylightSplay' });
    return false;
  }
  return patch(id, (o) => {
    const { splay: _old, ...rest } = o as CeilingOpening & { splay?: number };
    return (cm > 0 ? { ...rest, splay: r2(cm / 100) } : rest) as CeilingOpening;
  });
}

/** Rotate by `deg` degrees (the 15 degree buttons). */
export function rotateOpening(id: string, deg: number): boolean {
  return patch(id, (o) => ({ ...o, rotationY: normRotation(o.rotationY + (deg * Math.PI) / 180) }));
}

/** "Duvara hizala": the width axis parallel to the nearest wall. */
export function alignOpening(id: string): boolean {
  const room = ed().room;
  if (!room) return false;
  return patch(id, (o) => ({ ...o, rotationY: alignedRotation(o, room.floorPolygon) }));
}

/** Keyboard nudge of the whole opening: 1 cm, Alt 5 cm, Shift 10 cm; every nudge is its own undo step. */
export function nudgeOpening(id: string, arrow: 'ArrowLeft' | 'ArrowRight' | 'ArrowUp' | 'ArrowDown', mods: { shift: boolean; alt: boolean }): boolean {
  const step = mods.shift ? 0.1 : mods.alt ? 0.05 : 0.01;
  const dx = arrow === 'ArrowLeft' ? -step : arrow === 'ArrowRight' ? step : 0;
  const dz = arrow === 'ArrowUp' ? -step : arrow === 'ArrowDown' ? step : 0;
  return patch(id, (o) => ({ ...o, x: r2(o.x + dx), z: r2(o.z + dz) }));
}

export function deleteOpening(id: string): boolean {
  const zones = zonesOf();
  if (!zones.some((z) => z.id === id)) return false;
  const ok = commitLayer(zones.filter((z) => z.id !== id));
  if (ok && ui().selectedId === id) ui().select(null);
  return ok;
}

/**
 * Whether the "Işıklık ekle" tool is available: the API's exposure hint is TOP or UNKNOWN. An absent hint (an older API that cannot say) is NOT available,
 * unless a dev build declares the capability (`VITE_DECLARE_DESIGN_OPENINGS=1`: the owner tests against whatever API is at hand).
 */
export const addToolAvailable = (
  exposure: 'TOP' | 'COVERED' | 'UNKNOWN' | null,
  devOverride: boolean = import.meta.env.VITE_DECLARE_DESIGN_OPENINGS === '1',
): boolean => (exposure === null ? devOverride : exposure !== 'COVERED');
