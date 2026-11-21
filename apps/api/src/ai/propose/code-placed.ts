import { railAt, railForWindow, wallsOf, windowRailSpan } from '@keyif/scene-engine';
import type { CurtainRailLayer, RoomDocument, RoomOpening, SceneDocument } from '@keyif/scene-schema';

/**
 * AI-07 E6c: categories the server places by code instead of asking A5. Curtains go on windows, ceiling spots spread over the
 * room. Only categories with evidence; `ray-spot`, `stor` and pendants stay with the model.
 */
export const CODE_PLACED = { perde: 'WINDOW', spot: 'CEILING_SPREAD' } as const;

export const isCodePlaced = (category: string): boolean => Object.prototype.hasOwnProperty.call(CODE_PLACED, category);

/** A code-placed category that hangs on a window (a curtain); every such key is in `CURTAIN_CATEGORIES` (spec-asserted). */
export const hangsOnWindow = (category: string): boolean => isCodePlaced(category) && CODE_PLACED[category as keyof typeof CODE_PLACED] === 'WINDOW';

/** Fixed order in which spots take the server zones (`serverZones`), round-robin. */
export const SPOT_ZONE_ORDER = ['z-nw', 'z-ne', 'z-se', 'z-sw', 'z-top', 'z-bottom', 'z-left', 'z-right'] as const;

/**
 * The one window set for curtains (review M2c): windows in an outer wall (`room.openings`; the solver and the relation check
 * accept `onWindow` only there), largest area first, then id. `planSlots` uses it for its `NO_WINDOW` rule too.
 */
export function curtainWindows(room: RoomDocument): RoomOpening[] {
  return room.openings.filter((o) => o.type === 'WINDOW')
    .sort((a, b) => b.width * b.height - a.width * a.height || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** The internal relation of one code-placed item, already in real ids (opening id, server zone id). */
export interface CodeRelation { onWindow?: string; onWindowAlign?: 'centre' | 'start' | 'end'; zone?: string }

export interface CodePlacedItem { alias: string; category: string; width: number }

/**
 * Relations for the code-placed items. Curtains (review M1, F2): per window its own span on the rail (`windowRailSpan` of the
 * existing rail over the window, else of `railForWindow`), length `L`; curtain `k` (input order) fills windows in
 * `curtainWindows` order, first one per window, then a second where both fit the span (`w1 + w2 <= L`, i.e. `2w <= L` for one
 * product). A single curtain hangs `centre`, a pair `start` / `end` of that span. A window is full when a curtain of the
 * scene already hangs over its span (F4) or when its span overlaps the span of an earlier window on the same wall (each part
 * of a rail is given once), and a window takes no curtain that, centred on it, would run past its wall's ends. Curtains
 * beyond the capacity are returned in `full` (never sent to the solver; unplaced
 * `WINDOW_FULL`). Spots take the existing zones round-robin in `SPOT_ZONE_ORDER`; no zone gives `{}` (primary anchor).
 */
export function codeRelations(
  items: readonly CodePlacedItem[], room: RoomDocument, scene: SceneDocument, zoneIds: ReadonlySet<string>,
  curtainWidth: (productId: string) => number | null = () => null,
  curtainLayersEnabled = true,
): { relations: Map<string, CodeRelation>; full: string[] } {
  const relations = new Map<string, CodeRelation>();
  const walls = wallsOf(room.floorPolygon);
  const given: { wallIndex: number; start: number; end: number }[] = [];
  const windows = curtainWindows(room).flatMap((o) => {
    const wall = walls[o.wallIndex];
    if (!wall) return [];
    const span = windowSpan(room, scene, o, wall);
    const shared = given.some((g) => g.wallIndex === o.wallIndex && overlapsSpan(span, g.start, g.end));
    given.push({ wallIndex: o.wallIndex, ...span });
    // CV2-21 (R10): with the flag off a layered rail counts as full (the AI never writes layers then). A window over a layered rail takes one curtain per free layer (a slot naming no live curtain is free) and is full
    // only when none is free; a rail without layers is exactly as before (full as soon as a curtain hangs over its span).
    const rail = railAt(scene.curtainRails, o.wallIndex, o.offset + o.width / 2);
    const freeLayers = rail?.layers ? (curtainLayersEnabled ? freeLayerCount(rail.layers, scene, curtainWidth) : 0) : null;
    const taken = freeLayers === null ? curtainOver(scene, o, wall, span, curtainWidth) : freeLayers === 0;
    const centre = o.offset + o.width / 2;
    // A curtain centred on the window must stay on its wall (a 1.7 m curtain cannot hang at a 0.8 m window on a 1 m bay wall).
    const fits = (width: number) => centre - width / 2 >= -1e-6 && centre + width / 2 <= wall.length + 1e-6;
    return [{ id: o.id, length: span.end - span.start, full: shared || taken, fits, layers: freeLayers, hung: [] as CodePlacedItem[] }];
  });

  const waiting = items.filter((i) => hangsOnWindow(i.category));
  for (const w of windows) if (!w.full && waiting.length > 0 && w.fits(waiting[0]!.width)) w.hung.push(waiting.shift()!);
  for (const w of windows) {
    const first = w.hung[0];
    const next = waiting[0];
    // Layered windows never spread a pair side by side: each curtain takes its own layer (below).
    if (w.layers === null && first && next && first.width + next.width <= w.length + 1e-6) w.hung.push(waiting.shift()!);
  }
  for (const w of windows)
    while (w.layers !== null && w.hung.length > 0 && w.hung.length < w.layers && waiting.length > 0 && w.fits(waiting[0]!.width)) w.hung.push(waiting.shift()!);
  for (const w of windows) {
    if (w.layers !== null) for (const item of w.hung) relations.set(item.alias, { onWindow: w.id, onWindowAlign: 'centre' });
    else if (w.hung.length === 1) relations.set(w.hung[0]!.alias, { onWindow: w.id, onWindowAlign: 'centre' });
    else if (w.hung.length === 2) {
      relations.set(w.hung[0]!.alias, { onWindow: w.id, onWindowAlign: 'start' });
      relations.set(w.hung[1]!.alias, { onWindow: w.id, onWindowAlign: 'end' });
    }
  }

  const zones = SPOT_ZONE_ORDER.filter((z) => zoneIds.has(z));
  let k = 0;
  for (const item of items) {
    if (hangsOnWindow(item.category)) continue;
    relations.set(item.alias, zones.length > 0 ? { zone: zones[k++ % zones.length]! } : {});
  }
  return { relations, full: waiting.map((c) => c.alias) };
}

type Wall = ReturnType<typeof wallsOf>[number];
type Span = { start: number; end: number };

/** The window's own span on the existing rail over it, else on the rail `railForWindow` would add. */
function windowSpan(room: RoomDocument, scene: SceneDocument, o: RoomOpening, wall: Wall): Span {
  const rail = railAt(scene.curtainRails, o.wallIndex, o.offset + o.width / 2) ?? railForWindow(o, wall, room, 'probe');
  return windowRailSpan(rail, o);
}

const overlapsSpan = (span: Span, from: number, to: number): boolean => Math.min(to, span.end) - Math.max(from, span.start) > 1e-6;

/** CV2-21: the layers of a rail that hold no live curtain: a slot whose item is missing or not a curtain counts as free. */
function freeLayerCount(
  layers: readonly CurtainRailLayer[], scene: SceneDocument, curtainWidth: (productId: string) => number | null,
): number {
  return layers.filter((layer) => !scene.items.some((i) => i.id === layer.itemId && curtainWidth(i.productId) !== null)).length;
}

/** A curtain of the scene hanging anywhere over this window's span (its own width counted) leaves no room for a new one. */
function curtainOver(
  scene: SceneDocument, o: RoomOpening, wall: Wall, span: Span, curtainWidth: (productId: string) => number | null,
): boolean {
  return scene.items.some((i) => {
    const width = i.anchor === 'WALL' && i.wallIndex === o.wallIndex ? curtainWidth(i.productId) : null;
    if (width === null) return false;
    const along = alongOf(wall, i.position.x, i.position.z);
    return overlapsSpan(span, along - width / 2, along + width / 2);
  });
}

/**
 * AI-14 review S3: the curtain windows (`curtainWindows`) that already carry a curtain of the scene, by the same test
 * `codeRelations` uses to call a window full. `planSlots` takes it (`curtainedWindowIds`) so a named curtain slot asks only for
 * the windows still bare.
 */
export function curtainedWindowIds(
  room: RoomDocument, scene: SceneDocument, curtainWidth: (productId: string) => number | null, curtainLayersEnabled = true,
): Set<string> {
  const walls = wallsOf(room.floorPolygon);
  const out = new Set<string>();
  for (const o of curtainWindows(room)) {
    const wall = walls[o.wallIndex];
    if (!wall) continue;
    // CV2-21: over a layered rail a window is curtained only when no layer is free (see `codeRelations`).
    const rail = railAt(scene.curtainRails, o.wallIndex, o.offset + o.width / 2);
    const taken = rail?.layers ? !curtainLayersEnabled || freeLayerCount(rail.layers, scene, curtainWidth) === 0 : curtainOver(scene, o, wall, windowSpan(room, scene, o, wall), curtainWidth);
    if (taken) out.add(o.id);
  }
  return out;
}

function alongOf(wall: { start: readonly number[]; dir: readonly number[] }, x: number, z: number): number {
  return (x - wall.start[0]!) * wall.dir[0]! + (z - wall.start[1]!) * wall.dir[1]!;
}
