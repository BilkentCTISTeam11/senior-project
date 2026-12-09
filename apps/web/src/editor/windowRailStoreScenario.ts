/**
 * CV2-16g1b-3: the editor-store side of the window-rail snapshot (see scene-engine `windowRailScenario.ts`). Windows 1.2 / 1.5 / 1.8 m,
 * both mounts, the G3a curtain widths 1.4 / 2.0 / 2.8 m: `addCurtainRail`, curtains snapping onto the rail, validation codes, and
 * `fitOpeningScene` widening after a resize. `__golden__/window-rails-store.json` was generated on base commit 5e2ec158 (before the change).
 */
import { rectangularRoomPolygon, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { type EditorProduct } from './editor.api';
import { fitOpeningScene, useEditorStore } from './editor.store';

export const WINDOW_WIDTHS = [1.2, 1.5, 1.8] as const;
export const CURTAIN_WIDTHS = [1.4, 2.0, 2.8] as const;

const base: EditorProduct = {
  displayOnly: false,
  id: 'p', slug: 'p', name: 'p', price: 0, currency: 'TRY', width: 1, depth: 0.1, height: 2.5, anchorType: 'WALL', fixtureType: 'NONE',
  thumbnailUrl: null, available: true, vendor: { id: 'v', slug: 'v', companyName: 'V' }, variants: [],
  asset: { id: 'a', version: 1, tier: 'TIER_1', glbUrl: 'https://example.test/p.glb' }, assetVersions: [],
};
export const curtainOf = (w: number): EditorProduct => ({ ...base, id: `curtain-${w}`, slug: `curtain-${w}`, categorySlug: 'perde', width: w, depth: 0.12, height: 2.5 });

export const roomWith = (openings: RoomDocument['openings'], ceilingHeight = 2.7): RoomDocument => ({
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  floorPolygon: rectangularRoomPolygon(5, 3),
  ceilingHeight,
  openings,
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
});
export const emptySceneOf = (): SceneDocument => ({
  schemaVersion: 1,
  roomId: 'room',
  items: [],
  floor: { key: 'floor/oak-light' },
  defaultWall: { key: 'wall/paint-white' },
  walls: [],
  openings: [],
  lighting: { preset: 'DAYLIGHT', fixtureItemId: null },
});
export const curtainProducts = (): Record<string, EditorProduct> => Object.fromEntries(CURTAIN_WIDTHS.map((w) => [`curtain-${w}`, curtainOf(w)]));

const round = (v: unknown): unknown => {
  if (typeof v === 'number') return Math.round(v * 1e6) / 1e6;
  if (Array.isArray(v)) return v.map(round);
  if (v && typeof v === 'object') {
    return Object.fromEntries(Object.entries(v).filter(([k]) => k !== 'id').map(([k, x]) => [k, round(x)]));
  }
  return v;
};

export function windowRailStoreSnapshot(): unknown {
  const out: Record<string, unknown> = {};
  for (const w of WINDOW_WIDTHS) {
    for (const mount of ['WALL', 'CEILING'] as const) {
      const window = { id: 'w', wallIndex: 0, type: 'WINDOW' as const, width: w, height: 1.2, sillHeight: 0.9, offset: 1.4, swing: 'NONE' as const };
      const room = roomWith([window]);
      const reset = () =>
        useEditorStore.setState({ scene: emptySceneOf(), room, products: curtainProducts(), past: [], future: [], dirty: false });
      reset();
      const store = () => useEditorStore.getState();
      const first = store().addCurtainRail('w', mount);
      const again = store().addCurtainRail('w', mount);
      out[`${w}/${mount}/add`] = { first, again, rails: store().scene!.curtainRails };
      for (const cw of CURTAIN_WIDTHS) {
        reset();
        store().addCurtainRail('w', mount);
        const r = store().addItem(curtainOf(cw));
        if (!r.ok) throw new Error(r.reason);
        store().moveItem(r.value, { x: 3.9, y: 1, z: 0.05 }, 0);
        const item = store().scene!.items[0]!;
        out[`${w}/${mount}/curtain-${cw}`] = { position: item.position, wallIndex: item.wallIndex, issues: (store().validation?.issues ?? []).map((i) => [i.code, i.severity]) };
      }
      // A resize of the window (as the AI resize does): the rail widens to follow, the curtains re-hang.
      reset();
      store().addCurtainRail('w', mount);
      const r = store().addItem(curtainOf(1.4));
      if (!r.ok) throw new Error(r.reason);
      const grown = roomWith([{ ...window, width: w + 0.5 }]);
      const fitted = fitOpeningScene(store().scene!, grown, 'w', { productId: 'p' }, store().products, { oldSpan: { offset: 1.4, width: w } });
      out[`${w}/${mount}/resize`] = { rails: fitted.curtainRails, items: fitted.items.map((i) => i.position), finish: fitted.openings };
      const same = fitOpeningScene(store().scene!, room, 'w', { productId: 'p' }, store().products, { oldSpan: { offset: 1.4, width: w } });
      out[`${w}/${mount}/refit`] = { rails: same.curtainRails, finish: same.openings };
    }
  }
  return round(out);
}

/**
 * Review: window rails beside a DOOR on the same wall, through the store (add rail, curtains, resize fit, `setRoom` edits of the window, the
 * door and the room length with offsets kept). Windows 1.2 / 1.5 / 1.8 m, a 0.9 m door 0.1 / 0.4 m to the left or right.
 * `__golden__/window-door-rails-store.json` was generated on base commit 5e2ec158 (web and scene-engine sources both at the base).
 */
export function windowDoorStoreSnapshot(): unknown {
  const out: Record<string, unknown> = {};
  const store = () => useEditorStore.getState();
  for (const w of WINDOW_WIDTHS) {
    for (const gap of [0.1, 0.4]) {
      for (const side of ['left', 'right'] as const) {
        for (const mount of ['WALL', 'CEILING'] as const) {
          const window = { id: 'w', wallIndex: 0, type: 'WINDOW' as const, width: w, height: 1.2, sillHeight: 0.7, offset: 2.0, swing: 'NONE' as const };
          const door = { id: 'd', wallIndex: 0, type: 'DOOR' as const, width: 0.9, height: 2.1, sillHeight: 0, offset: side === 'right' ? 2.0 + w + gap : 2.0 - gap - 0.9, swing: 'INWARD_LEFT' as const };
          const room = { ...roomWith([window, door]), floorPolygon: rectangularRoomPolygon(6, 3) };
          const reset = () => useEditorStore.setState({ scene: emptySceneOf(), room, products: curtainProducts(), past: [], future: [], dirty: false });
          const key = `${w}/${gap}/${side}/${mount}`;
          for (const cw of CURTAIN_WIDTHS) {
            reset();
            const added = store().addCurtainRail('w', mount);
            const r = store().addItem(curtainOf(cw));
            if (!r.ok) throw new Error(r.reason);
            store().moveItem(r.value, { x: 3.9, y: 1, z: 0.05 }, 0);
            const base = { added, rails: store().scene!.curtainRails, item: store().scene!.items[0]!.position, issues: (store().validation?.issues ?? []).map((i) => [i.code, i.severity]) };
            const edits: [string, RoomDocument][] = [
              ['window-move', { ...room, openings: [{ ...window, offset: 2.3 }, door] }],
              ['window-grow', { ...room, openings: [{ ...window, width: w + 0.3 }, door] }],
              ['door-move', { ...room, openings: [window, { ...door, offset: door.offset + (side === 'right' ? 0.2 : -0.2) }] }],
              ['door-grow', { ...room, openings: [window, { ...door, width: 1.2 }] }],
              ['room-grow', { ...room, floorPolygon: rectangularRoomPolygon(7.5, 3) }],
              ['window-fit', room],
            ];
            const after: Record<string, unknown> = {};
            for (const [name, next] of edits) {
              reset();
              store().addCurtainRail('w', mount);
              const c = store().addItem(curtainOf(cw));
              if (!c.ok) throw new Error(c.reason);
              store().moveItem(c.value, { x: 3.9, y: 1, z: 0.05 }, 0);
              if (name === 'window-fit') {
                const fitted = fitOpeningScene(store().scene!, { ...room, openings: [{ ...window, width: w + 0.4 }, door] }, 'w', { productId: 'p' }, store().products, { oldSpan: { offset: 2.0, width: w } });
                after[name] = { rails: fitted.curtainRails, items: fitted.items.map((i) => i.position) };
              } else {
                store().setRoom(next);
                after[name] = { rails: store().scene!.curtainRails, items: store().scene!.items.map((i) => i.position), blocks: (store().validation?.issues ?? []).filter((i) => i.severity === 'BLOCK').map((i) => i.code) };
              }
            }
            out[`${key}/curtain-${cw}`] = { ...base, after };
          }
        }
      }
    }
  }
  return round(out);
}
