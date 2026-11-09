/**
 * CV2-16g1b-3: representative WINDOW scenes whose curtain-rail behaviour must not change when rails are generalised to doors.
 * `windowRailSnapshot()` computes rails, normalisation, bindings, curtain validation and daylight for 1.2 / 1.5 / 1.8 m windows
 * and the G3a curtain widths 1.4 / 2.0 / 2.8 m. `__golden__/window-rails.json` holds its output generated from the base commit
 * 5e2ec158 (before the change); `windowRailsUnchanged.test.ts` compares. Only APIs that exist on the base commit are used.
 */
import { emptyScene, rectangularRoomPolygon, type CurtainRail, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { curtainOnRail, normaliseCurtainRails, railForWindow, railHeight } from './curtainRails';
import { resolveExterior, windowFillLights } from './lighting';
import { reconcileOpeningBindings } from './openingBindings';
import { wallsOf } from './polygon';
import { type ProductDims, validateScene } from './validation';

export const WINDOW_WIDTHS = [1.2, 1.5, 1.8] as const;
export const CURTAIN_WIDTHS = [1.4, 2.0, 2.8] as const;

const round = (v: unknown): unknown => {
  if (typeof v === 'number') return Math.round(v * 1e6) / 1e6;
  if (Array.isArray(v)) return v.map(round);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, round(x)]));
  return v;
};

const roomOf = (width: number, depth: number, ceiling: number, openings: RoomDocument['openings'], extra: Partial<RoomDocument> = {}): RoomDocument => ({
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  floorPolygon: rectangularRoomPolygon(width, depth),
  ceilingHeight: ceiling,
  openings,
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
  ...extra,
});
const win = (id: string, wallIndex: number, offset: number, width: number, sillHeight = 0.9, height = 1.2): RoomDocument['openings'][number] => ({
  id,
  wallIndex,
  type: 'WINDOW',
  width,
  height,
  sillHeight,
  offset,
  swing: 'NONE',
});

const curtainDims = (w: number): ProductDims => ({ productId: `curtain-${w}`, width: w, depth: 0.12, height: 2.55, anchorType: 'WALL', categorySlug: 'perde' });
const curtainItem = (id: string, w: number, p: { x: number; y: number; z: number }, wallIndex = 0): SceneDocument['items'][number] => ({
  id,
  productId: `curtain-${w}`,
  variantId: null,
  assetVersion: 1,
  position: p,
  rotationY: 0,
  anchor: 'WALL',
  wallIndex,
  origin: 'MANUAL',
});

export function windowRailSnapshot(): unknown {
  const out: Record<string, unknown> = {};
  const sun = resolveExterior({ preset: 'DAYLIGHT', fixtureItemId: null, exterior: { azimuth: 0, elevation: 45, intensity: 1, colorTemp: 3000 } });
  const products = new Map(CURTAIN_WIDTHS.map((w) => [`curtain-${w}`, curtainDims(w)]));

  const rooms: [string, RoomDocument][] = [
    ['plain-2.7', roomOf(5, 4, 2.7, [win('a', 0, 0.8, 1.2), win('b', 0, 2.4, 1.5, 1.4), win('c', 0, 4.1, 0.8), win('d', 2, 1, 1.8, 0.9)])],
    ['low-2.5', roomOf(4, 3, 2.5, [win('a', 0, 1.4, 1.8, 1.2, 1.4)])],
    ['dropped-ceiling', roomOf(4, 3, 2.7, [win('a', 0, 1.4, 1.2)], { ceilingAreas: [{ id: 'ca', x: 1, z: 0, width: 2, depth: 1, elevation: 0.3 }] })],
  ];
  for (const [name, room] of rooms) {
    const walls = wallsOf(room.floorPolygon);
    for (const mount of ['WALL', 'CEILING'] as const) {
      const rails: CurtainRail[] = [];
      for (const o of room.openings) {
        const rail = railForWindow(o, walls[o.wallIndex]!, room, `r-${o.id}`, mount, rails);
        rails.push(rail);
      }
      out[`${name}/${mount}/rails`] = rails;
      const lowered = rails.map((r) => ({ ...r, height: 1.0 }));
      out[`${name}/${mount}/normalised-lowered`] = normaliseCurtainRails(room, { curtainRails: lowered }).curtainRails;
      out[`${name}/${mount}/heights`] = rails.map((r) => railHeight(r, room));
      // Every G3a curtain width on every rail: position, validation issues, daylight.
      for (const w of CURTAIN_WIDTHS) {
        rails.forEach((rail, i) => {
          const o = room.openings[i]!;
          const wall = walls[o.wallIndex]!;
          const p = curtainOnRail(rail, wall, o.offset + o.width / 2, 2.55, railHeight(rail, room), w);
          const scene: SceneDocument = { ...emptyScene('room'), curtainRails: rails, items: [curtainItem('c', w, p, o.wallIndex)] };
          const result = validateScene(room, scene, products, { skipWalkway: true });
          const fills = windowFillLights(room, scene, sun, { max: 6, curtains: new Map([['c', w]]) });
          out[`${name}/${mount}/curtain-${w}/${o.id}`] = {
            p,
            issues: result.issues.map((x) => [x.code, x.severity]),
            fills: fills.map((f) => [f.openingId, f.intensity]),
          };
        });
      }
    }
  }

  // The 1.2 / 1.5 / 1.8 m windows singly, with a stale curtain left off the rail (no curtain on a window at all).
  for (const w of WINDOW_WIDTHS) {
    const room = roomOf(5, 3, 2.7, [win('w', 0, 1.4, w)]);
    const wall = wallsOf(room.floorPolygon)[0]!;
    const rail = railForWindow(room.openings[0]!, wall, room, 'r');
    out[`single-${w}/rail`] = rail;
    const bare = validateScene(room, { ...emptyScene('room'), curtainRails: [rail], items: [curtainItem('c', 1.4, { x: 4.9, y: 0.15, z: 0.22 })] }, products, { skipWalkway: true });
    out[`single-${w}/off-window`] = bare.issues.map((x) => [x.code, x.severity]);
    // Bindings: move, resize, sill change, delete, move to another wall.
    const scene: SceneDocument = {
      ...emptyScene('room'),
      curtainRails: [rail],
      items: CURTAIN_WIDTHS.slice(0, 1).map((cw) => curtainItem('c', cw, curtainOnRail(rail, wall, 2.0, 2.55, rail.height, cw))),
    };
    const edits: [string, Partial<RoomDocument['openings'][number]> | null][] = [
      ['move', { offset: 2.2 }],
      ['grow', { width: w + 0.4 }],
      ['shrink', { width: Math.max(0.6, w - 0.4) }],
      ['sill', { sillHeight: 1.3 }],
      ['wall', { wallIndex: 1 }],
      ['delete', null],
    ];
    for (const [name, patch] of edits) {
      const next: RoomDocument = { ...room, openings: patch ? [{ ...room.openings[0]!, ...patch }] : [] };
      const r = reconcileOpeningBindings(room, next, scene, products);
      out[`single-${w}/bind-${name}`] = { rails: r.scene.curtainRails, items: r.scene.items.map((i) => i.position), notes: r.notes };
    }
  }
  return round(out);
}
