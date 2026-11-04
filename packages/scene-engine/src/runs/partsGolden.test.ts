/**
 * CV3-04a §9 golden run parts (`__golden__/parts-*.txt`): keys, slabs, sizes, end cuts, edges, cutouts, looks and the
 * world quads in 0.1 mm, the open ends, `inRun` and the run-part issues of reference kitchens on the Renoda line. A change
 * here changes how stored kitchens are drawn and cut: review it as a geometry change (`vitest -u` only then).
 */
import { describe, expect, it } from 'vitest';
import type { KitchenRun, PlacedItem, RoomDocument } from '@keyif/scene-schema';
import { sinkDims } from '../recessTestKit';
import { interiorWallFromAttachment } from '../structures';
import type { ProductDims } from '../validation';
import { applyRunPoses } from './layout';
import { CATALOG, lineDims, lineMember as m, partLine, partsOf } from './parts.testkit';
import { cornerRoom, faced, item, rectRoom, roomOf, run, sceneOf } from './runs.testkit';

function golden(room: RoomDocument, items: PlacedItem[], runs: KitchenRun[], guests: PlacedItem[] = []): string {
  const dims = new Map<string, ProductDims>([...lineDims, ['basin', sinkDims({ productId: 'basin', width: 0.5, depth: 0.4 })]]);
  for (const id of ['base', 'sink']) dims.set(id, { ...dims.get(id)!, acceptsRecessed: true, carriesItems: true, categorySlug: 'mutfak-modulu' });
  const derived = applyRunPoses(room, faced(room, sceneOf(items, runs)), dims, CATALOG);
  const r = partsOf(room, { ...derived, items: [...derived.items, ...guests] }, CATALOG, dims);
  const out: string[] = [];
  for (const [runId, { parts, openEnds }] of r.runs) {
    const end = (e: (typeof openEnds)[number]) => `${e.side}@${Math.round(e.u * 10000)}${e.side === 'legB' ? `/${Math.round(e.w * 10000)}:${e.memberId}` : ''}`;
    out.push(`# ${runId} open=${openEnds.map(end).join(',') || '-'}`);
    out.push(...parts.map(partLine));
  }
  out.push(`inRun ${[...r.inRun].sort().join(',') || '-'}`);
  out.push(...r.issues.map((i) => `${i.code} ${i.severity} [${i.itemIds.join(',')}] ${JSON.stringify(i.details ?? {})}`));
  return `${out.join('\n')}\n`;
}

const L = (deg: number, q: PlacedItem[], p: PlacedItem[]) =>
  golden(cornerRoom(deg), [...q, ...p], [run('p', 'w0', { fixedEnd: 'END', corners: { end: 'q' } }), run('q', 'w1', { corners: { start: 'p' } })]);
const door = { id: 'd', wallIndex: 0, type: 'DOOR' as const, width: 0.8, height: 2, sillHeight: 0, offset: 2.6, swing: 'INWARD_LEFT' as const };
const partition = interiorWallFromAttachment(rectRoom(6, 3).floorPolygon, { wallIndex: 0, offset: 3 }, { length: 1.6, thickness: 0.1 }, 's')!;
const cornice = { height: 0.06, finish: 'white-matt' };

const cases: Record<string, () => string> = {
  'straight-door': () =>
    golden(rectRoom(4, 3, { openings: [door] }), [m('a', 'r', 0), m('b', 'r', 0.6, 'drawer'), m('c', 'r', 1.2, 'sink', { size: { width: 0.9 } })], [
      run('r', 'w0', { worktop: { finish: 'oak' }, plinth: { height: 0.1, recess: 0.05, finish: 'anthracite-matt' } }),
    ]),
  'l-90': () => L(90, [m('l', 'q', 0, 'cornerL'), m('q2', 'q', 0.9)], [m('p1', 'p', 0.9), m('p2', 'p', 1.5)]),
  'u-blind': () =>
    golden(rectRoom(4, 3), [
      m('a1', 'a', 0.9), m('a2', 'a', 1.5),
      m('b0', 'b', 0, 'cornerL'), m('b1', 'b', 0.9), m('b2', 'b', 2.945, 'blind', { options: { blindSide: 'R' } }),
      m('c1', 'c', 0.6), m('c2', 'c', 1.2),
    ], [
      run('a', 'w3', { fixedEnd: 'END', corners: { end: 'b' } }),
      run('b', 'w0', { corners: { start: 'a', end: 'c' } }),
      run('c', 'w1', { corners: { start: 'b' } }),
    ]),
  'l-87': () => L(87, [m('l', 'q', 0.048, 'cornerL')], [m('p1', 'p', 0.934)]),
  'butt-80': () => L(80, [m('q1', 'q', 0.106)], [m('p1', 'p', 0.715)]),
  'open-135': () => L(135, [m('q1', 'q', 0)], [m('p1', 'p', 0.62)]),
  cutouts: () => {
    const room = rectRoom(4, 3);
    const items = [m('a', 'r', 0), m('b', 'r', 0.6, 'sink', { size: { width: 0.8 } }), m('c', 'r', 1.4)];
    return golden(room, items, [run('r', 'w0')], [
      item('g', 'basin', { anchor: 'SURFACE', parentItemId: 'b', position: { x: 1.0, y: 0.86, z: 0.3 }, rotationY: 0 }),
      item('h', 'basin', { anchor: 'SURFACE', parentItemId: 'c', position: { x: 1.7, y: 0.86, z: 0.3 }, rotationY: 0.3 }),
    ]);
  },
  'partition-free-end': () =>
    golden(rectRoom(6, 3, { structures: [partition] }), [
      m('a', 'pb', 0, 'base', { size: { width: 0.8 } }), m('b', 'pb', 0.8, 'base', { size: { width: 0.8 } }),
      m('u1', 'pw', 0, 'wall', { size: { width: 0.8 } }), m('u2', 'pw', 0.8, 'wall', { size: { width: 0.8 } }),
    ], [
      { ...run('pb', 'x'), wall: { structureId: 's', side: 'A' } },
      { ...run('pw', 'x', { kind: 'WALL', cornice }), wall: { structureId: 's', side: 'A' } },
    ]),
  'reflex-end': () =>
    golden(roomOf([[0, 0], [4, 0], [4, 2], [2, 2], [2, 4], [0, 4]]), [m('a', 'r', 0), m('b', 'r', 0.6)], [run('r', 'w2', { fixedEnd: 'END' })]),
  // 04a review MJ1 / mn1: an END_PANEL capping the free end; an L leg B without a joiner.
  'end-panel': () => golden(rectRoom(4, 3), [m('a', 'r', 0), m('b', 'r', 0.6, 'drawer'), m('e', 'r', 1.2, 'endPanel')], [run('r', 'w0')]),
  'l-no-joiner': () => golden(cornerRoom(90), [m('l', 'q', 0, 'cornerL'), m('q2', 'q', 0.9)], [run('q', 'w1')]),
  'wall-cornice': () =>
    golden(cornerRoom(90), [
      m('c', 'q', 0, 'wallCorner', { size: { width: 0.6, height: 0.72, depth: 0.6 } }), m('q2', 'q', 0.6, 'wall'), m('p1', 'p', 0.6, 'wall'),
    ], [
      run('p', 'w0', { kind: 'WALL', fixedEnd: 'END', corners: { end: 'q' }, cornice }),
      run('q', 'w1', { kind: 'WALL', corners: { start: 'p' }, cornice }),
    ]),
};

describe('CV3-04a golden run parts', () => {
  it.each(Object.keys(cases))('%s', async (name) => {
    await expect(cases[name]!()).toMatchFileSnapshot(`__golden__/parts-${name}.txt`);
  });
});
