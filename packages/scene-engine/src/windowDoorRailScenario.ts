/**
 * CV2-16g1b-3 review: window rails beside a DOOR on the same wall must behave exactly as they did before doors could carry rails.
 * Windows 1.2 / 1.5 / 1.8 m, a 0.9 m door 0.1 m or 0.4 m to the left or right, both mounts, the G3a curtain widths 1.4 / 2.0 / 2.8 m:
 * rails, normalisation, bindings (window and door edits), validation, daylight (open and glazed door) and wall reproject.
 * `__golden__/window-door-rails.json` was generated from base commit 5e2ec158; only APIs that exist there are used.
 */
import { emptyScene, rectangularRoomPolygon, type CurtainRail, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { curtainOnRail, normaliseCurtainRails, railForWindow, railHeight } from './curtainRails';
import { resolveExterior, windowFillLights } from './lighting';
import { reconcileOpeningBindings } from './openingBindings';
import { wallsOf } from './polygon';
import { type ProductDims, validateScene } from './validation';
import { reprojectWallItems } from './wallReproject';

export const NEIGHBOUR_WINDOW_WIDTHS = [1.2, 1.5, 1.8] as const;
export const NEIGHBOUR_CURTAIN_WIDTHS = [1.4, 2.0, 2.8] as const;
type Opening = RoomDocument['openings'][number];

const round = (v: unknown): unknown => {
  if (typeof v === 'number') return Math.round(v * 1e6) / 1e6;
  if (Array.isArray(v)) return v.map(round);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, round(x)]));
  return v;
};
const roomOf = (width: number, openings: Opening[]): RoomDocument => ({
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  floorPolygon: rectangularRoomPolygon(width, 3),
  ceilingHeight: 2.7,
  openings,
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
});
const curtainDims = (w: number): ProductDims => ({ productId: `curtain-${w}`, width: w, depth: 0.12, height: 2.55, anchorType: 'WALL', categorySlug: 'perde' });
const curtainItem = (w: number, p: { x: number; y: number; z: number }): SceneDocument['items'][number] => ({
  id: 'c',
  productId: `curtain-${w}`,
  variantId: null,
  assetVersion: 1,
  position: p,
  rotationY: 0,
  anchor: 'WALL',
  wallIndex: 0,
  origin: 'MANUAL',
});

export function windowDoorRailSnapshot(): unknown {
  const out: Record<string, unknown> = {};
  const sun = resolveExterior({ preset: 'DAYLIGHT', fixtureItemId: null, exterior: { azimuth: 0, elevation: 45, intensity: 1, colorTemp: 3000 } });
  const products = new Map(NEIGHBOUR_CURTAIN_WIDTHS.map((w) => [`curtain-${w}`, curtainDims(w)]));
  for (const W of NEIGHBOUR_WINDOW_WIDTHS) {
    for (const gap of [0.1, 0.4]) {
      for (const side of ['left', 'right'] as const) {
        const window: Opening = { id: 'w', wallIndex: 0, type: 'WINDOW', width: W, height: 1.2, sillHeight: 0.7, offset: 2.0, swing: 'NONE' };
        const door: Opening = { id: 'd', wallIndex: 0, type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: side === 'right' ? 2.0 + W + gap : 2.0 - gap - 0.9, swing: 'INWARD_LEFT' };
        const room = roomOf(6, [window, door]);
        const wall = wallsOf(room.floorPolygon)[0]!;
        for (const mount of ['WALL', 'CEILING'] as const) {
          const key = `${W}/${gap}/${side}/${mount}`;
          const rail: CurtainRail = railForWindow(window, wall, room, 'r', mount);
          out[`${key}/rail`] = rail;
          out[`${key}/height`] = railHeight(rail, room);
          out[`${key}/normalised`] = [
            normaliseCurtainRails(room, { curtainRails: [rail] }).curtainRails,
            normaliseCurtainRails(room, { curtainRails: [{ ...rail, height: 1.0 }] }).curtainRails,
            normaliseCurtainRails(room, { curtainRails: [{ ...rail, offset: rail.offset - 0.1, length: rail.length + 0.2 }] }).curtainRails,
          ];
          const second = railForWindow(window, wall, room, 'r2', mount, [rail]);
          out[`${key}/second-rail-attempt`] = second;
          for (const cw of NEIGHBOUR_CURTAIN_WIDTHS) {
            const p = curtainOnRail(rail, wall, window.offset + W / 2, 2.55, railHeight(rail, room), cw);
            const scene: SceneDocument = { ...emptyScene('room'), curtainRails: [rail], items: [curtainItem(cw, p)] };
            const validation = validateScene(room, scene, products, { skipWalkway: true }).issues.map((x) => [x.code, x.severity]);
            const curtains = new Map([['c', cw]]);
            const fillsOpen = windowFillLights(room, scene, sun, { max: 6, openDoors: { d: true }, curtains }).map((f) => [f.openingId, f.intensity]);
            const fillsGlazed = windowFillLights(room, scene, sun, { max: 6, fittedOpeningIds: new Set(['d']), glazedOpenings: new Map([['d', 0.6]]), curtains }).map((f) => [f.openingId, f.intensity]);
            // Bindings: window edits and door edits (the door's edits must move nothing).
            const edits: [string, RoomDocument][] = [
              ['window-move', roomOf(6, [{ ...window, offset: 2.3 }, door])],
              ['window-grow', roomOf(6, [{ ...window, width: W + 0.3 }, door])],
              ['window-sill', roomOf(6, [{ ...window, sillHeight: 1.1 }, door])],
              ['door-move', roomOf(6, [window, { ...door, offset: door.offset + (side === 'right' ? 0.2 : -0.2) }])],
              ['door-grow', roomOf(6, [window, { ...door, width: 1.2 }])],
              ['door-delete', roomOf(6, [window])],
              ['window-delete', roomOf(6, [door])],
            ];
            const bind = Object.fromEntries(
              edits.map(([name, next]) => {
                const r = reconcileOpeningBindings(room, next, scene, products);
                return [name, { rails: r.scene.curtainRails, items: r.scene.items.map((i) => i.position), notes: r.notes }];
              }),
            );
            // Room grows 6 -> 7.5 m with the opening offsets kept.
            const grown = roomOf(7.5, [window, door]);
            const reproject = reprojectWallItems(room, grown, scene, products).items.map((i) => i.position);
            out[`${key}/curtain-${cw}`] = { p, validation, fillsOpen, fillsGlazed, bind, reproject };
          }
        }
      }
    }
  }
  return round(out);
}
