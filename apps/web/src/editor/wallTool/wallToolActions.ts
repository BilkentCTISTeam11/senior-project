import { effectiveRoom, resolveWall, wallPanelDepth } from '@keyif/scene-engine';
import { isDesignZoneOfKind, WALL_TREATMENT_LIMITS, type DesignZone, type RoomDocument, type WallLedEdge, type WallPanel, type WallPanelStyle, type WallRecess, type WallZone } from '@keyif/scene-schema';
import { useEditorStore } from '../editor.store';
import { WALL_FAMILY_STYLES, type WallFamily } from '../customDesignTypes';
import { commitLayer, newZoneId, zonesOf } from '../designZones/designZoneActions';
import { baseWallFinish, commitChecked, wallIndexOfId, type WallNotice } from '../designWalls/designWallActions';
import { openingRects, r2 } from '../designWalls/wallFrame';
import { WALL_PANEL_DEFAULT_KEY } from '../three/WallTreatmentZone';
import { DEFAULT_SPAN_ALIGN, DEFAULT_SPAN_WIDTH, spanWidths, STORAGE_LOOK_KINDS, storageTemplateCandidates, type StorageDraft } from '../storage';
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
 * The stretches of a wall free of doors and windows (a lining over an opening is dropped by the engine) and of the wall's other zones (no
 * overlap), each at least `SPAN_MIN_CM` long, whole cm, in wall order.
 */
export function freeStretches(room: RoomDocument, zones: readonly DesignZone[], wallId: string, ignoreZoneIds: readonly string[] = []): { from: number; to: number }[] {
  const ref = resolveWall(room, { wallId });
  if (!ref) return [];
  const length = ref.segment.length;
  const design = effectiveRoom(room, { designZones: zones as DesignZone[] });
  const blocks = [
    ...openingRects(design, ref.index).map((r) => [r.u0, r.u1] as const),
    ...zones.filter((z): z is WallZone => isDesignZoneOfKind(z, 'WALL_ZONE') && z.wallId === wallId && !ignoreZoneIds.includes(z.id)).map((z) => [z.from, z.to] as const),
  ].sort((a, b) => a[0] - b[0]);
  const out: { from: number; to: number }[] = [];
  let cursor = 0;
  const consider = (from: number, to: number) => {
    const f = Math.ceil(from * 100 - 1e-6) / 100 + 0; // + 0: never -0
    const t = Math.floor(to * 100 + 1e-6) / 100;
    if (t - f >= SPAN_MIN_CM / 100 - 1e-6) out.push({ from: f, to: t });
  };
  for (const [a, b] of blocks) {
    consider(cursor, Math.min(a, length));
    cursor = Math.max(cursor, b);
  }
  consider(cursor, length);
  return out;
}

/** The span a new treatment takes on a wall: the longest free stretch (`freeStretches`). Null when nothing of `SPAN_MIN_CM` is left. */
export function defaultSpan(room: RoomDocument, zones: readonly DesignZone[], wallId: string, ignoreZoneId?: string): { from: number; to: number } | null {
  return freeStretches(room, zones, wallId, ignoreZoneId ? [ignoreZoneId] : []).reduce<{ from: number; to: number } | null>(
    (best, s) => (!best || s.to - s.from > best.to - best.from ? s : best),
    null,
  );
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
  // A "TV duvarı" part stays on its group's wall (the hub row and the TV unit are per wall).
  if (zone.wallId === wallId || zone.groupId) return false;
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
  let from = r2(Math.max(0, fromCm / 100));
  let to = r2(Math.min(length, toCm / 100));
  // A "TV duvarı" side panel ends at the TV unit, which stands under the group's raised centre band.
  const band = zone.groupId ? groupZonesOf(zonesOf(), zone.groupId).find((z) => z.id !== zone.id && (z.bottom ?? 0) > 0) : undefined;
  if (band && (zone.bottom ?? 0) === 0) {
    if (zone.from < band.from) to = Math.min(to, band.from);
    else from = Math.max(from, band.to);
  }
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

/* ------------------------------------------------------------------------------------------------------------------------------------------
 * CV3-10-4 (spec §4.3): niş and gömme raf. A recess needs a lining of at least 10 cm ("duvar önüne çıkma", the tool offers 10 / 15 / 20 cm);
 * the first recess deepens a thin panel lining to 15 cm, removing the last one returns it to the panel's own depth. Every write is one
 * `commitChecked` (one undo step); the 1 cm snap of the layer applies to the recess too. Fit, overlap and depth against the lining are the
 * engine's `RECESS_*` BLOCKs: the recess stays and the tool shows the text (as every other layer refusal).
 * ---------------------------------------------------------------------------------------------------------------------------------------- */

const L = WALL_TREATMENT_LIMITS;
/** "Duvar önüne çıkma" choices for a lining with recesses (cm). */
export const RECESS_LINING_CM = [10, 15, 20] as const;
export const RECESS_LINING_DEFAULT_CM = 15;
/** A new recess: width and height (cm, smaller when the zone has no room), bottom edge above the zone bottom (cm). */
export const RECESS_DEFAULT = Object.freeze({ width: 60, height: 60, bottom: 90 });
/** The smallest recess the tool lays (cm). */
export const RECESS_MIN_CM = 15;

const floorCm = (m: number) => Math.floor(m * 100 + 1e-6) / 100;
const ceilCm = (m: number) => Math.ceil(m * 100 - 1e-6) / 100;
/** The deepest recess a lining allows (the board behind it stays), whole cm. */
export const recessMaxDepth = (protrusion: number) => floorCm(protrusion - L.recessBackBoard);
const ceilingOf = () => ed().room?.ceilingHeight ?? 2.6;
const zoneBand = (z: WallZone) => ({ bottom: z.bottom ?? 0, top: Math.min(z.top ?? ceilingOf(), ceilingOf()) });

/** Adds a recess (60 x 60 cm at 90 cm, or what fits) in the widest gap of the zone. Returns its id. One commit. */
export function addRecess(zoneId: string): string | null {
  const zone = zoneById(zoneId);
  if (!zone || zone.protrusion === undefined) return null;
  const recesses = zone.recesses ?? [];
  if (recesses.length >= L.recessesPerZone) {
    notify({ code: 'recessCap', params: { max: L.recessesPerZone } });
    return null;
  }
  // The widest gap along the zone, keeping the margin to the zone ends and to the other recesses.
  const m = L.recessMargin;
  const taken = recesses.map((r) => [r.from - m, r.to + m] as const).sort((a, b) => a[0] - b[0]);
  let gap: [number, number] | null = null;
  let cursor = zone.from + m;
  for (const [a, b] of [...taken, [zone.to - m, Infinity] as const]) {
    if (!gap || a - cursor > gap[1] - gap[0]) gap = [cursor, a];
    cursor = Math.max(cursor, b);
  }
  const band = zoneBand(zone);
  const width = Math.min(RECESS_DEFAULT.width / 100, floorCm(gap![1] - gap![0]));
  const height = Math.min(RECESS_DEFAULT.height / 100, floorCm(band.top - band.bottom - 2 * m));
  if (width < RECESS_MIN_CM / 100 - 1e-6 || height < RECESS_MIN_CM / 100 - 1e-6) {
    notify({ code: 'recessNoRoom' });
    return null;
  }
  const from = ceilCm((gap![0] + gap![1]) / 2 - width / 2);
  const bottom = Math.max(ceilCm(band.bottom + m), Math.min(ceilCm(band.bottom + RECESS_DEFAULT.bottom / 100), floorCm(band.top - m - height)));
  const protrusion = zone.protrusion >= L.recessMinLining - 1e-9 ? zone.protrusion : RECESS_LINING_DEFAULT_CM / 100;
  const id = newZoneId();
  const recess: WallRecess = { id, from: r2(from), to: r2(from + width), bottom: r2(bottom), top: r2(bottom + height), depth: recessMaxDepth(protrusion) };
  notify(null);
  return patchTreatment(zoneId, (z) => ({ ...z, protrusion, recesses: [...recesses, recess] })) ? id : null;
}

export type RecessPatch = Partial<Pick<WallRecess, 'from' | 'to' | 'bottom' | 'top' | 'depth' | 'shelves' | 'led' | 'ledSides' | 'ledShelves' | 'backGlow'>>;

/** Edits one recess (metres; clamped to the panel less its 5 cm margin and to the lining depth, shelves to 0-6). A lighting extra turned off drops its key; no shelves drops `ledShelves`; `backGlow` takes the back finish off. A recess that would turn inside out is refused. One commit. */
export function setRecess(zoneId: string, recessId: string, patch: RecessPatch): boolean {
  return patchTreatment(zoneId, (z) => {
    const recess = z.recesses?.find((r) => r.id === recessId);
    if (!recess) return null;
    const next: WallRecess = { ...recess, ...patch };
    // The steppers stay inside the panel (5 cm of lining around) and the lining depth, so a RECESS_* BLOCK only flags stored data.
    const band = zoneBand(z);
    const clampAxis = (lo: number, hi: number, a: 'from' | 'bottom', b: 'to' | 'top') => {
      if (patch[a] !== undefined && patch[b] !== undefined) {
        // A move keeps the size.
        const size = recess[b] - recess[a];
        next[a] = Math.max(lo, Math.min(hi - size, next[a]));
        next[b] = next[a] + size;
      } else if (patch[b] !== undefined) next[b] = Math.min(hi, next[b]);
      else if (patch[a] !== undefined) next[a] = Math.max(lo, next[a]);
    };
    clampAxis(ceilCm(z.from + L.recessMargin), floorCm(z.to - L.recessMargin), 'from', 'to');
    clampAxis(ceilCm(band.bottom + L.recessMargin), floorCm(band.top - L.recessMargin), 'bottom', 'top');
    for (const k of ['from', 'to', 'bottom', 'top'] as const) next[k] = r2(next[k]);
    const maxDepth = z.protrusion !== undefined && z.protrusion >= L.recessMinLining - 1e-9 ? recessMaxDepth(z.protrusion) : L.recessDepth[1];
    next.depth = Math.min(L.recessDepth[1], patch.depth !== undefined ? maxDepth : Infinity, Math.max(L.recessDepth[0], r2(next.depth)));
    if (next.from < 0 || next.bottom < 0 || next.to - next.from < RECESS_MIN_CM / 100 - 1e-6 || next.top - next.bottom < RECESS_MIN_CM / 100 - 1e-6) {
      notify({ code: 'recessSmall', params: { min: RECESS_MIN_CM } });
      return null;
    }
    if (patch.shelves !== undefined) {
      const shelves = Math.min(L.recessShelves, Math.max(0, Math.round(patch.shelves)));
      if (shelves === 0) {
        delete next.shelves;
        delete next.ledShelves;
      } else next.shelves = shelves;
    }
    for (const k of ['led', 'ledSides', 'ledShelves', 'backGlow'] as const) if (patch[k] === false) delete next[k];
    // CV3-11 §4.6: a back-lit back is a diffuser panel, it takes no finish (`RECESS_BACKGLOW_WITH_FINISH`). A future back-finish picker must clear `backGlow` the same way.
    if (patch.backGlow) delete next.backFinish;
    if (JSON.stringify(next) === JSON.stringify(recess)) return null;
    return { ...z, recesses: z.recesses!.map((r) => (r.id === recessId ? next : r)) };
  });
}

/** Removes one recess; the last one takes the deep lining back to the panel's own depth. One commit. */
export function removeRecess(zoneId: string, recessId: string): boolean {
  notify(null);
  return patchTreatment(zoneId, (z) => {
    const rest = (z.recesses ?? []).filter((r) => r.id !== recessId);
    if (rest.length === (z.recesses ?? []).length) return null;
    if (rest.length) return { ...z, recesses: rest };
    const { recesses: _gone, ...zone } = z;
    return { ...zone, protrusion: z.panel ? liningFor(z.panel) : z.protrusion } as WallZone;
  });
}

/** "Duvar önüne çıkma" of a lining with recesses (cm, one of `RECESS_LINING_CM`); a recess deeper than the new lining allows follows it. One commit. */
export function setRecessLining(zoneId: string, cm: number): boolean {
  if (!(RECESS_LINING_CM as readonly number[]).includes(cm)) return false;
  const protrusion = cm / 100;
  const max = recessMaxDepth(protrusion);
  return patchTreatment(zoneId, (z) =>
    z.protrusion === protrusion || !z.recesses?.length ? null : { ...z, protrusion, recesses: z.recesses.map((r) => (r.depth > max ? { ...r, depth: max } : r)) },
  );
}

/* ------------------------------------------------------------------------------------------------------------------------------------------
 * CV3-10-4 (spec §4.4, owner decision 2026-12-01): "TV duvarı" is a preset of the wall tool, not a hub card. One wall pick lays, in ONE undo
 * step: a storage `tv` run through the storage tool's own `createStorage` (the standard 1.8 m unit, centred on the wall's free stretch), a
 * `SLAT` centre band over the unit (from 10 cm above the unit top to the ceiling, hidden LED on top) and, where the stretch has room, a `FLAT`
 * side panel on each side of the unit (full height, 15 cm lining, a lit recess with 3 shelves). The zones share one `groupId` so the hub
 * lists one "TV duvarı" row and "Hepsini sil" removes them together; the TV unit stays a normal storage run (its own card and row).
 *
 * The storage planner does not see wall linings (a run stands on the wall face), so the unit is planned first and the panels are laid
 * around it: the centre band stops above the unit (a raised lining is an obstacle only over its own height), the sides end at the unit.
 * ---------------------------------------------------------------------------------------------------------------------------------------- */

/** Gap between the TV unit top and the centre band (m), the widest side panel (m) and the narrowest one worth laying (m). */
export const TV_BAND_GAP = 0.1;
export const TV_SIDE_MAX = 1.0;
export const TV_SIDE_MIN = 0.4;
const TV_LINING = RECESS_LINING_DEFAULT_CM / 100;

export type TvWallResult = { centreId: string; groupId: string } | null;

/** The TV unit's draft: the look the storage flow shows first, its standard height, the standard width snapped to what the wall builds. */
function tvDraft(wallId: string): StorageDraft | null {
  const s = ed();
  const seedKeys = s.storageCatalog.seedKeys;
  const candidate = storageTemplateCandidates('tv', seedKeys)[0];
  const entry = candidate ? s.templates.get(candidate.main) : undefined;
  if (!entry) return null;
  const options = entry.lineOptions;
  const look = Object.fromEntries(STORAGE_LOOK_KINDS.map((k) => [k, options?.[k].find((o) => !o.hidden)?.id]).filter(([, v]) => v !== undefined));
  const range = entry.revisions.get(entry.currentRev)?.params.height;
  const base: StorageDraft = { preset: 'tv', picks: [{ wallId }], look, ...(range ? { height: range.standard?.[0] ?? range.min } : {}) };
  const whole = s.previewStorage(base);
  if ('refused' in whole || whole.free === undefined) return base;
  const width = spanWidths('tv', s.templates, seedKeys, whole.free).filter((w) => w <= DEFAULT_SPAN_WIDTH.tv + 1e-6).at(-1);
  const span = width !== undefined ? { ...base, span: { width, align: DEFAULT_SPAN_ALIGN } } : base;
  return 'refused' in s.previewStorage(span) ? base : span;
}

export function createTvWall(wallId: string): TvWallResult {
  const s = ed();
  const room = s.room;
  const ref = room ? resolveWall(room, { wallId }) : null;
  if (!room || !ref || !s.scene) return null;
  if (s.storageCatalog.status !== 'ready') {
    notify({ code: s.storageCatalog.status === 'loading' ? 'tvLoading' : 'tvUnavailable' });
    return null;
  }
  const draft = tvDraft(wallId);
  const plan = draft ? s.previewStorage(draft) : null;
  if (!draft || !plan || 'refused' in plan) {
    notify({ code: 'tvNoRoom' });
    return null;
  }
  // Where the unit stands along the wall (the stored run frame: START measures from the wall start, END from its end).
  const L0 = ref.segment.length;
  let u0 = Infinity;
  let u1 = -Infinity;
  let height = 0;
  for (const m of plan.members) {
    const run = plan.runs.find((r) => r.id === m.runId)!;
    const a = run.fixedEnd === 'END' ? L0 - run.inset - m.runOffset - m.config.width : run.inset + m.runOffset;
    u0 = Math.min(u0, a);
    u1 = Math.max(u1, a + m.config.width);
    height = Math.max(height, m.config.height ?? 0);
  }
  const zones = zonesOf();
  const stretch = freeStretches(room, zones, wallId).find((f) => f.from <= u0 + 1e-6 && f.to >= u1 - 1e-6);
  if (!stretch) {
    notify({ code: 'tvNoRoom' });
    return null;
  }
  const ceiling = room.ceilingHeight;
  const bandBottom = ceilCm(height + TV_BAND_GAP);
  if (ceiling - bandBottom < 0.6) {
    notify({ code: 'tvNoRoom' });
    return null;
  }
  const groupId = newZoneId(zones);
  const finish = baseWallFinish(ref.index);
  const centrePanel: WallPanel = { style: 'SLAT', finish: { key: WALL_PANEL_DEFAULT_KEY.SLAT! }, led: 'TOP' };
  const centreId = newZoneId([...zones, { id: groupId } as DesignZone]);
  const from = ceilCm(u0);
  const to = floorCm(u1);
  const centre = { id: centreId, groupId, kind: 'WALL_ZONE', wallId, from, to, bottom: bandBottom, protrusion: liningFor(centrePanel), panel: centrePanel, ...(finish ? { finish } : {}) } as WallZone;
  const sides: WallZone[] = [];
  const side = (a: number, b: number) => {
    if (b - a < TV_SIDE_MIN - 1e-6) return;
    const id = newZoneId([...zones, centre, ...sides, { id: groupId } as DesignZone]);
    const m = 0.1;
    const top = Math.min(2.1, floorCm(ceiling - 0.35));
    const recess: WallRecess = { id: newZoneId([...zones, centre, ...sides, { id } as DesignZone]), from: r2(a + m), to: r2(b - m), bottom: 0.45, top, depth: recessMaxDepth(TV_LINING), shelves: 3, led: true };
    const panel: WallPanel = { style: 'FLAT', finish: { key: WALL_PANEL_DEFAULT_KEY.FLAT! } };
    sides.push({ id, groupId, kind: 'WALL_ZONE', wallId, from: r2(a), to: r2(b), protrusion: TV_LINING, panel, ...(top - 0.45 >= RECESS_MIN_CM / 100 ? { recesses: [recess] } : {}), ...(finish ? { finish } : {}) } as WallZone);
  };
  // A side panel takes the rest of the stretch when less than `TV_SIDE_MIN` of bare wall would be left beside it.
  side(u0 - stretch.from <= TV_SIDE_MAX + TV_SIDE_MIN ? stretch.from : floorCm(u0 - TV_SIDE_MAX), floorCm(u0));
  side(ceilCm(u1), stretch.to - u1 <= TV_SIDE_MAX + TV_SIDE_MIN ? stretch.to : ceilCm(u1 + TV_SIDE_MAX));

  // One undo step: the zones' commit and the storage commit become one history entry (the entry between them is dropped); a storage
  // refusal puts everything back as it was.
  const before = { scene: s.scene, past: s.past, future: s.future, validation: s.validation, dirty: s.dirty };
  notify(null);
  if (!commitChecked([...zones, ...sides.slice(0, 1), centre, ...sides.slice(1)], centreId, notify)) return null;
  // The plan's placement quota applies like in the storage flow (the server refuses a save over it).
  const r = ed().createStorage(draft, s.placementLimit ?? null);
  if (!r.ok) {
    useEditorStore.setState(before);
    notify(r.refusal.key === 'editor.placementLimit' ? { code: 'tvLimit', params: { limit: Number(r.refusal.params?.limit ?? 0) } } : { code: 'tvNoRoom' });
    return null;
  }
  useEditorStore.setState((st) => ({ past: st.past.slice(0, -1) }));
  return { centreId, groupId };
}

/** The zones of a group ("TV duvarı"), in wall order. */
export const groupZonesOf = (zones: readonly DesignZone[], groupId: string): WallZone[] =>
  treatedZonesOf(zones).filter((z) => z.groupId === groupId).sort((a, b) => a.from - b.from);

/** "Hepsini sil": every zone of the group in one commit (the TV unit is a storage run of its own and stays). */
export function removeGroup(groupId: string): boolean {
  const zones = zonesOf();
  if (!zones.some((z) => z.groupId === groupId)) return false;
  notify(null);
  return commitLayer(zones.filter((z) => z.groupId !== groupId));
}
