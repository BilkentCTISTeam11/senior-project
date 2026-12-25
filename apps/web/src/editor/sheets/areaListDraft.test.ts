import { describe, expect, it } from 'vitest';
import { floorElevationAt, validateCeilingAreas, validateRaisedAreas } from '@keyif/scene-engine';
import type { CeilingArea, RaisedArea, Vec2 } from '@keyif/scene-schema';
import en from '../../i18n/locales/en.json';
import tr from '../../i18n/locales/tr.json';
import {
  LIST_CAPS,
  addFrameRow,
  addRect,
  applyStepResult,
  commit,
  detachGroup,
  frameRowFromFrame,
  HISTORY_LIMIT,
  listDraftFromRoom,
  listItems,
  newHistory,
  parseFrameRow,
  parseLists,
  previewStep,
  removeRow,
  rowsByParsed,
  toWire,
  undo,
  updateRow,
  type ListDraft,
} from './areaListDraft';
import { areaListsEnabled, roomHoldsListData } from './areaListGate';

const floor: Vec2[] = [[0, 0], [5, 0], [5, 4], [0, 4]];
const room = (raisedAreas: RaisedArea[] = [], ceilingAreas: CeilingArea[] = []) => ({
  floorPolygon: floor, ceilingHeight: 2.7, raisedAreas, ceilingAreas, ceilingFrame: undefined,
});
const rect = (id: string, x: number, z: number, w = 0.5, d = 0.5, elevation = 0.1): RaisedArea => ({ id, x, z, width: w, depth: d, elevation });
const stepOnce = (draft: ListDraft, kind: 'raised' | 'ceiling', a: Vec2, b: Vec2, side: 1 | -1, rise: number) => {
  const parsed = parseLists(draft, floor);
  const stepRoom = { floorPolygon: floor, ceilingHeight: 2.7, raisedAreas: parsed.raised, ceilingAreas: parsed.ceiling };
  const preview = previewStep(stepRoom, kind, { id: 's', a: { p: a }, b: { p: b }, side, elevation: String(rise * 100) });
  if (!preview?.result.ok) return { draft, preview };
  const rows = kind === 'raised' ? parsed.raisedRows : parsed.ceilingRows;
  const areas = kind === 'raised' ? parsed.raised : parsed.ceiling;
  return { draft: applyStepResult(draft, kind, rowsByParsed(rows, areas), preview.result), preview };
};

describe('addStep through the list model: the owner\'s three cases', () => {
  it('(1) two parallel steps: three levels 0 / 15 / 30 and two risers', () => {
    let draft = listDraftFromRoom(room());
    draft = stepOnce(draft, 'raised', [1, 0], [1, 4], -1, 0.15).draft;
    const second = stepOnce(draft, 'raised', [3, 0], [3, 4], -1, 0.15);
    expect(second.preview?.levels).toEqual([15, 30]);
    draft = second.draft;
    const parsed = parseLists(draft, floor);
    expect(parsed.raised).toHaveLength(2);
    const at = (x: number) => floorElevationAt({ raisedAreas: parsed.raised }, x, 2);
    expect([at(0.5), at(2), at(4)].map((v) => Math.round(v * 100))).toEqual([0, 15, 30]);
    expect(validateRaisedAreas({ ...room(parsed.raised) }, LIST_CAPS)).toEqual([]);
    // a third call in a row keeps working (caps are passed explicitly)
    expect(stepOnce(draft, 'raised', [4, 0], [4, 4], -1, 0.1).preview?.result.ok).toBe(true);
  });

  it('(2) step + platform: two rectangles flush against each other validate (shared-edge riser)', () => {
    const platform = { ...rect('p', 0, 0, 2, 1, 0.4) };
    const step = { ...rect('s', 0, 1, 2, 0.5, 0.2) };
    const parsed = parseLists(listDraftFromRoom(room([platform, step])), floor);
    expect(parsed.ok).toBe(true);
    expect(validateRaisedAreas(room(parsed.raised), LIST_CAPS)).toEqual([]);
  });

  it('(2b) a step line through a rectangle is refused AREA_STEP_SHAPE', () => {
    const draft = listDraftFromRoom(room([rect('r', 1, 1, 2, 2, 0.2)]));
    const out = stepOnce(draft, 'raised', [2, 0], [2, 4], -1, 0.15);
    expect(out.preview?.result).toMatchObject({ ok: false, code: 'AREA_STEP_SHAPE' });
  });

  it('(3) two non-crossing diagonals are accepted; a crossing one is refused with the named code', () => {
    let draft = listDraftFromRoom(room());
    draft = stepOnce(draft, 'raised', [0, 2], [2, 0], 1, 0.15).draft;
    const second = stepOnce(draft, 'raised', [0, 3], [3, 0], 1, 0.15);
    expect(second.preview?.levels).toEqual([15, 30]);
    const crossing = stepOnce(draft, 'raised', [0, 0], [5, 4], 1, 0.15);
    expect(crossing.preview?.result).toMatchObject({ ok: false, code: 'RAISED_BAND_LINES_CROSS' });
  });

  it('refusal codes all have tr and en texts', () => {
    const codes = ['RAISED_BAND_INVALID', 'RAISED_BAND_LINES_CROSS', 'RAISED_SHAPE_CONFLICT', 'RAISED_HOLE_INVALID', 'RAISED_AREAS_OVERLAP', 'RAISED_NEIGHBOUR_SAME_HEIGHT', 'RAISED_NO_BASE', 'AREA_STEP_SHAPE', 'AREA_GROUP_INVALID', 'TOO_MANY_RAISED_AREAS'];
    const ceiling = ['CEILING_BAND_INVALID', 'CEILING_BAND_LINES_CROSS', 'CEILING_OVERLAP_CROSSING', 'CEILING_HOLES_UNSUPPORTED', 'CEILING_HOLE_INVALID', 'CEILING_SHAPE_CONFLICT', 'CEILING_TRANSITION_INVALID', 'AREA_STEP_SHAPE', 'TOO_MANY_CEILING_AREAS'];
    for (const l of [tr, en]) {
      for (const c of codes) expect((l.editor.raisedArea.errors as Record<string, string>)[c], c).toBeTruthy();
      for (const c of ceiling) expect((l.editor.ceilingArea.errors as unknown as Record<string, unknown>)[c], c).toBeTruthy();
    }
    const keys = (o: object): string[] => Object.entries(o).flatMap(([k, v]) => (typeof v === 'object' ? keys(v).map((x) => `${k}.${x}`) : [k]));
    expect(keys(tr.editor.areaList).sort()).toEqual(keys(en.editor.areaList).sort());
  });

  it('ceiling: a step on the ceiling list gives the drop level', () => {
    const out = stepOnce(listDraftFromRoom(room()), 'ceiling', [1, 0], [1, 4], -1, 0.1);
    expect(out.preview?.levels).toEqual([10]);
    expect(parseLists(out.draft, floor).ceiling).toHaveLength(1);
  });
});

describe('rows: byte-identical round trip and wire shape', () => {
  const ring: RaisedArea = { id: 'ring', x: 1, z: 1, width: 3, depth: 2, elevation: 0.3, polygon: [[1, 1], [4, 1], [4, 3], [1, 3]], holes: [[[2, 1.5], [3, 1.5], [3, 2.5], [2, 2.5]]] };
  const band: RaisedArea = { id: 'band', x: 0, z: 0, width: 2, depth: 4, elevation: 0.2, polygon: [[0, 0], [2, 0], [2, 4], [0, 4]], bandSplit: { first: { a: [0, 0], b: [0, 4], side: 1 }, second: { a: [2, 0], b: [2, 4], side: -1 } } };
  const free: RaisedArea = { id: 'free', x: 3, z: 0, width: 1.123456, depth: 1, elevation: 0.123, polygon: [[3, 0], [4.123456, 0], [3.5, 1]] };
  const grouped: RaisedArea = { id: 'g1', x: 0, z: 0, width: 0.5, depth: 0.5, elevation: 0.1, groupId: 'grp', preset: { kind: 'COFFER', params: { n: 3 } } };
  const ceilScan: CeilingArea = { id: 'c', x: 0, z: 0, width: 1, depth: 1, elevation: 0.1, polygon: [[0, 0], [1, 0], [0.5, 1]], transition: { kind: 'CHAMFER', run: 0.237 } };

  it('unchanged ring / band / free polygon / grouped / scanned ceiling items are sent exactly as stored', () => {
    const draft = listDraftFromRoom(room([ring, band, free, grouped], [ceilScan]));
    const parsed = parseLists(draft, floor);
    const wire = toWire(parsed, false);
    const stored = [ring, band, free, grouped];
    wire.raisedAreas.forEach((w, i) => expect(JSON.stringify(w)).toBe(JSON.stringify(stored[i])));
    expect(JSON.stringify(wire.ceilingAreas[0])).toBe(JSON.stringify(ceilScan));
    expect('split' in wire.raisedAreas[0]!).toBe(false);
    expect(wire.ceilingFrame).toBeUndefined();
  });

  it('a plain rectangle keeps today\'s `split: null`; a height edit of a ring keeps polygon and holes', () => {
    const plain = rect('plain', 0, 0);
    let draft = listDraftFromRoom(room([plain, ring]));
    draft = updateRow(draft, 'raised', 'ring', { elevation: '35' });
    const wire = toWire(parseLists(draft, floor), false);
    expect(wire.raisedAreas[0]).toEqual({ ...plain, split: null });
    expect(wire.raisedAreas[1]).toEqual({ ...ring, elevation: 0.35 });
    expect('split' in wire.raisedAreas[1]!).toBe(false);
  });

  it('ceiling: an edited rectangle carries its transition key (null for Dik); removing the frame sends null', () => {
    const c: CeilingArea = { id: 'c1', x: 0, z: 0, width: 1, depth: 1, elevation: 0.1 };
    const draft = listDraftFromRoom({ ...room([], [c]) });
    const wire = toWire(parseLists(draft, floor), true);
    expect(wire.ceilingAreas[0]).toEqual({ ...c, transition: null });
    expect(wire.ceilingFrame).toBeNull();
    expect(toWire(parseLists(addFrameRow(draft), floor), false).ceilingFrame).toEqual({ width: 0.3, elevation: 0.15, transition: null });
  });

  it('PRO-V2-14: one changed number leaves the others as stored (rectangle, frame, frame profile)', () => {
    const r: RaisedArea = { id: 'r', x: 0.013, z: 0.027, width: 1.234, depth: 0.996, elevation: 0.153 };
    const draft = listDraftFromRoom(room([r]));
    const edited = updateRow(draft, 'raised', 'r', { rect: { ...draft.raised[0]!.rect!, width: '130' } });
    expect(parseLists(edited, floor).raised).toEqual([{ ...r, width: 1.3 }]);

    const frame = { width: 0.304, elevation: 0.153, transition: { kind: 'CHAMFER' as const, run: 0.104 } };
    const row = frameRowFromFrame(frame);
    expect(parseFrameRow({ ...row, elevation: '20' })).toEqual({ ...frame, elevation: 0.2 });
    expect(parseFrameRow({ ...row, width: '30.4' })).toEqual({ ...frame, width: 0.304 });

    const profile = [{ run: 0.404, drop: 0.203 }, { run: 0.297, drop: 0.203 }];
    const salon = frameRowFromFrame({ width: 0.701, elevation: 0.203, profile });
    expect(parseFrameRow(salon)).toEqual({ width: 0.701, elevation: 0.203, profile });
    expect(parseFrameRow({ ...salon, salon: ['50', '30', '20'] })).toEqual({ width: 0.797, elevation: 0.203, profile: [{ run: 0.5, drop: 0.203 }, { run: 0.297, drop: 0.203 }] });
    // 40.2 is typed: a change, although it rounds to the shown 40.
    expect(parseFrameRow({ ...salon, salon: ['40.2', '30', '20'] })).toMatchObject({ profile: [{ run: 0.402 }, { run: 0.297 }] });
  });

  it('an invalid text names the row and keeps it out of the lists', () => {
    let draft = listDraftFromRoom(room([rect('a', 0, 0), rect('b', 1, 1)]));
    draft = updateRow(draft, 'raised', 'b', { elevation: 'x' });
    const parsed = parseLists(draft, floor);
    expect(parsed.ok).toBe(false);
    expect(parsed.errors).toEqual({ b: 'numbers' });
    expect(parsed.raised.map((a) => a.id)).toEqual(['a']);
  });
});

describe('groups, undo, scale', () => {
  const g = (id: string): RaisedArea => ({ ...rect(id, Number(id.slice(1)) * 0.6, 0, 0.5, 0.5, 0.1), groupId: 'grp', preset: id === 'g0' ? { kind: 'KASET', params: {} } : undefined } as RaisedArea);
  it('a group is one list item at its first member; detach drops groupId and preset from every member', () => {
    const draft = listDraftFromRoom(room([g('g0'), rect('x', 4, 3), g('g1'), g('g2')]));
    const items = listItems(draft.raised);
    expect(items.map((i) => i.type)).toEqual(['group', 'row']);
    expect(items[0]).toMatchObject({ groupId: 'grp', preset: { kind: 'KASET' } });
    const detached = detachGroup(draft, 'raised', 'grp');
    expect(listItems(detached.raised)).toHaveLength(4);
    const wire = toWire(parseLists(detached, floor), false);
    for (const w of wire.raisedAreas) expect(w).not.toHaveProperty('groupId');
    expect(wire.raisedAreas.some((w) => 'preset' in w)).toBe(false);
  });

  it('undo keeps 20 snapshots, coalesces typing into one step and restores the earlier draft', () => {
    let h = newHistory(listDraftFromRoom(room()));
    for (let i = 0; i < 25; i++) h = commit(h, addRect(h.draft, 'raised', floor));
    expect(h.past).toHaveLength(HISTORY_LIMIT);
    const before = h.draft.raised.length;
    let t = commit(h, updateRow(h.draft, 'raised', h.draft.raised[0]!.key, { elevation: '1' }), 'k');
    t = commit(t, updateRow(t.draft, 'raised', t.draft.raised[0]!.key, { elevation: '12' }), 'k');
    expect(t.past).toHaveLength(HISTORY_LIMIT);
    expect(undo(t).draft.raised[0]!.elevation).toBe('15');
    const removed = commit(h, removeRow(h.draft, 'raised', h.draft.raised[0]!.key));
    expect(undo(removed).draft.raised).toHaveLength(before);
  });

  it('32 raised and 64 ceiling rows parse and validate inside the budget', () => {
    const raised = Array.from({ length: 32 }, (_, i) => ({ id: `r${i}`, x: (i % 8) * 0.6, z: Math.floor(i / 8) * 0.9, width: 0.5, depth: 0.5, elevation: 0.1 + (i % 2) * 0.05 }));
    const ceil = Array.from({ length: 64 }, (_, i) => ({ id: `c${i}`, x: (i % 16) * 0.3, z: 0.3 * Math.floor(i / 16), width: 0.25, depth: 0.25, elevation: 0.1 }));
    const start = performance.now();
    const parsed = parseLists(listDraftFromRoom(room(raised, ceil)), floor);
    expect(parsed.ok && parsed.raised.length === 32 && parsed.ceiling.length === 64).toBe(true);
    validateRaisedAreas(room(parsed.raised), LIST_CAPS);
    validateCeilingAreas({ ...room(parsed.raised, parsed.ceiling) }, LIST_CAPS);
    expect(performance.now() - start).toBeLessThan(2000);
  });
});

describe('the support gate', () => {
  const plain = { raisedAreas: [rect('a', 0, 0)], ceilingAreas: [] };
  it('is off for a 0/1-area room without flag or capability, on with any of the three', () => {
    expect(areaListsEnabled(undefined, plain, '')).toBe(false);
    expect(areaListsEnabled({}, { raisedAreas: [], ceilingAreas: [] }, '')).toBe(false);
    expect(areaListsEnabled(undefined, plain, '1')).toBe(true);
    expect(areaListsEnabled({ shapesSupported: 2 }, plain, '')).toBe(true);
    expect(areaListsEnabled(undefined, { raisedAreas: [rect('a', 0, 0), rect('b', 1, 1)], ceilingAreas: [] }, '')).toBe(true);
  });
  it('a stored ceiling free polygon is old data and does not open the gate', () => {
    expect(roomHoldsListData({ raisedAreas: [], ceilingAreas: [{ id: 'c', x: 0, z: 0, width: 1, depth: 1, elevation: 0.1, polygon: [[0, 0], [1, 0], [0, 1]] }] })).toBe(false);
  });
});
