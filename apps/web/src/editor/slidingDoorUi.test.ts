import { describe, expect, it } from 'vitest';
import { rectangularRoomPolygon, type RoomDocument, type RoomStructure } from '@keyif/scene-schema';
import { slideSpecOf } from './three/slidingProduct';
import { effectiveStackSide, faceAction, faceButtonPressed, faceOfSwing, flipSideForFace, neededFreeWallCm, slideFaceChoice, newBlockIssues, passesFacet, pocketDoorOnStructure, slideSideBlocks, slideStackArrow, stackSideAction, stackSideOfSwing, thickenInteriorWall } from './slidingDoorUi';
import { type EditorProduct } from './editor.api';

const product = (operation: string, slideMode: string | null, width = 1, extra: object = {}) =>
  ({
    width,
    height: 2.2,
    opening: { openingType: 'DOOR', operation, slideMode, clearWidth: 0.9, clearHeight: 2.1, slideDepth: 0.1, stackHint: 'LEFT', ...extra },
  }) as unknown as EditorProduct;

describe('stackSideOfSwing', () => {
  it('reads the side of a swing, none for NONE', () => {
    expect(stackSideOfSwing('INWARD_LEFT')).toBe('LEFT');
    expect(stackSideOfSwing('OUTWARD_RIGHT')).toBe('RIGHT');
    expect(stackSideOfSwing('NONE')).toBeNull();
  });
});

describe('slideSideBlocks (the stack-side pre-check, spec 2.7)', () => {
  const barn = slideSpecOf(product('SLIDING', 'SURFACE'))!;
  const hole = { offset: 1.5, width: 0.9 };
  it('a free run on both sides blocks nothing', () => {
    expect(slideSideBlocks(barn, hole, { wallLength: 4, siblings: [] })).toEqual({ LEFT: null, RIGHT: null });
  });
  it('a hole 1.0 m from the left end leaves no room for the 1.0 m leaf plus 2 cm on the left only', () => {
    expect(slideSideBlocks(barn, { offset: 1.0, width: 0.9 }, { wallLength: 4, siblings: [] })).toEqual({ LEFT: 'NO_STACK_SPACE', RIGHT: null });
  });
  it('the exact minimum run (leaf + 0.02) is allowed; a centimetre less is not', () => {
    expect(slideSideBlocks(barn, { offset: 1.02, width: 0.9 }, { wallLength: 4, siblings: [] }).LEFT).toBeNull();
    expect(slideSideBlocks(barn, { offset: 1.0, width: 0.9 }, { wallLength: 4, siblings: [] }).LEFT).toBe('NO_STACK_SPACE');
  });
  it('a sibling opening beside the hole blocks that side', () => {
    const siblings = [{ offset: 0.4, width: 0.9 }];
    expect(slideSideBlocks(barn, hole, { wallLength: 4, siblings }).LEFT).toBe('NO_STACK_SPACE');
    expect(slideSideBlocks(barn, hole, { wallLength: 4, siblings }).RIGHT).toBeNull();
  });
  it('a pocket door needs the run too; an in-frame door never does', () => {
    const pocket = slideSpecOf(product('SLIDING', 'POCKET', 0.9))!;
    const frame = slideSpecOf(product('SLIDING', 'IN_FRAME', 1.5))!;
    const tight = { offset: 0.1, width: 0.9 };
    expect(slideSideBlocks(pocket, tight, { wallLength: 4, siblings: [] }).LEFT).toBe('NO_STACK_SPACE');
    expect(slideSideBlocks(frame, tight, { wallLength: 1.05, siblings: [] })).toEqual({ LEFT: null, RIGHT: null });
  });
});

describe('door facets over the loaded pages (spec 8 answer 8)', () => {
  const hinged = product('SINGLE_LEAF', null);
  const barn = product('SLIDING', 'SURFACE');
  const pocket = product('SLIDING', 'POCKET', 0.9);
  const frame = product('SLIDING', 'IN_FRAME', 1.5);
  const nullMode = product('SLIDING', null);
  it('Tümü passes everything', () => {
    for (const p of [hinged, barn, pocket, frame, nullMode]) expect(passesFacet(p, 'ALL', 'ALL')).toBe(true);
  });
  it('Menteşeli is every door that does not slide', () => {
    expect([hinged, barn, pocket, frame, nullMode].map((p) => passesFacet(p, 'HINGED', 'ALL'))).toEqual([true, false, false, false, false]);
  });
  it('Sürgülü passes the sliding ones (a NULL-mode one too) and the sub-mode narrows it', () => {
    expect([hinged, barn, pocket, frame, nullMode].map((p) => passesFacet(p, 'SLIDING', 'ALL'))).toEqual([false, true, true, true, true]);
    expect([hinged, barn, pocket, frame, nullMode].map((p) => passesFacet(p, 'SLIDING', 'SURFACE'))).toEqual([false, true, false, false, false]);
    expect([hinged, barn, pocket, frame, nullMode].map((p) => passesFacet(p, 'SLIDING', 'POCKET'))).toEqual([false, false, true, false, false]);
    expect([hinged, barn, pocket, frame, nullMode].map((p) => passesFacet(p, 'SLIDING', 'IN_FRAME'))).toEqual([false, false, false, true, false]);
  });
  it('the needed free wall is leaf + 2 cm, for barn and pocket only', () => {
    expect(neededFreeWallCm(barn)).toBe(102);
    expect(neededFreeWallCm(pocket)).toBe(92);
    expect(neededFreeWallCm(frame)).toBeNull();
    expect(neededFreeWallCm(hinged)).toBeNull();
  });
});

describe('thickenInteriorWall (spec 11.3)', () => {
  const wall = (extra: Partial<RoomStructure> = {}): RoomStructure => ({ id: 'w1', kind: 'WALL', shape: 'RECT', x: 3, z: 2.5, width: 2, depth: 0.1, rotationY: 0, ...extra });
  const column: RoomStructure = { id: 'c1', kind: 'COLUMN', shape: 'RECT', x: 5, z: 4, width: 0.3, depth: 0.3, rotationY: 0 };
  const room = (structures: RoomStructure[]): Pick<RoomDocument, 'floorPolygon' | 'openings' | 'structures'> => ({
    floorPolygon: rectangularRoomPolygon(6, 5),
    openings: [],
    structures,
  });

  it('sets the wall depth and keeps everything else, including the other structures', () => {
    const result = thickenInteriorWall(room([wall(), column]), 'w1', 0.125);
    expect(result).toMatchObject({ ok: true, previous: 0.1 });
    if (!result.ok) return;
    expect(result.structures).toEqual([wall({ depth: 0.125 }), column]);
  });
  it('refuses a column, an unknown id and an outer wall (no structure has its id): outer walls are never touched', () => {
    expect(thickenInteriorWall(room([wall(), column]), 'c1', 0.125)).toEqual({ ok: false, reason: 'NOT_FOUND' });
    expect(thickenInteriorWall(room([wall()]), 'nope', 0.125)).toEqual({ ok: false, reason: 'NOT_FOUND' });
    expect(thickenInteriorWall(room([]), 'wall-0', 0.125)).toEqual({ ok: false, reason: 'NOT_FOUND' });
  });
  it('refuses a wall that is already at least that thick', () => {
    expect(thickenInteriorWall(room([wall({ depth: 0.125 })]), 'w1', 0.125)).toEqual({ ok: false, reason: 'THICKER' });
    expect(thickenInteriorWall(room([wall({ depth: 0.2 })]), 'w1', 0.125)).toEqual({ ok: false, reason: 'THICKER' });
  });
  it('refuses a result the structure validation rejects (a wall flush with the outer wall would poke through it)', () => {
    // Centre line 0.05 m from wall 0 (z = 0): a 0.10 wall's edge is exactly on the boundary; 0.125 crosses it.
    const flush = wall({ z: 0.05, rotationY: 0 });
    const result = thickenInteriorWall(room([flush]), 'w1', 0.125);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe('INVALID');
      expect(result.issues?.[0]?.code).toBe('STRUCTURE_OUTSIDE');
    }
  });
  it('does not blame the action for an issue the room already had', () => {
    const outside = wall({ z: -1 });
    const result = thickenInteriorWall(room([outside]), 'w1', 0.125);
    expect(result.ok).toBe(true);
  });
});

describe('stack side reading (review round)', () => {
  const spec = (hint: 'LEFT' | 'RIGHT' | null) => ({ stackHint: hint });
  it('effectiveStackSide: the swing side, with NONE the stackHint, else LEFT', () => {
    expect(effectiveStackSide('INWARD_RIGHT', spec('LEFT'))).toBe('RIGHT');
    expect(effectiveStackSide('OUTWARD_LEFT', spec('RIGHT'))).toBe('LEFT');
    expect(effectiveStackSide('NONE', spec('RIGHT'))).toBe('RIGHT');
    expect(effectiveStackSide('NONE', spec(null))).toBe('LEFT');
  });
  it('stackSideAction: no-op for the side already stacked (INWARD or OUTWARD), a save otherwise and from NONE', () => {
    expect(stackSideAction('INWARD_LEFT', 'LEFT')).toBeNull();
    expect(stackSideAction('OUTWARD_LEFT', 'LEFT')).toBeNull();
    expect(stackSideAction('OUTWARD_LEFT', 'RIGHT')).toBe('INWARD_RIGHT');
    expect(stackSideAction('NONE', 'LEFT')).toBe('INWARD_LEFT');
  });
  it('slideStackArrow: SURFACE and POCKET only, the effective side', () => {
    expect(slideStackArrow(product('SLIDING', 'SURFACE'), { swing: 'NONE', width: 0.9 })).toEqual({ side: 'LEFT', length: 0.6 });
    expect(slideStackArrow(product('SLIDING', 'POCKET', 0.9), { swing: 'INWARD_RIGHT', width: 0.9 })!.side).toBe('RIGHT');
    expect(slideStackArrow(product('SLIDING', 'IN_FRAME', 1.5), { swing: 'INWARD_LEFT', width: 1.5 })).toBeNull();
  });
});

describe('pocketDoorOnStructure and newBlockIssues', () => {
  const pocket = { ...product('SLIDING', 'POCKET', 0.9), id: 'p1', available: true } as unknown as EditorProduct;
  (pocket.opening as { openingType: string }).openingType = 'DOOR';
  const hinged = { ...product('SINGLE_LEAF', null, 0.9), id: 'h1', available: true } as unknown as EditorProduct;
  const room = { structureOpenings: [{ id: 'so', structureId: 'w1', type: 'DOOR' as const, width: 0.9, height: 2.1, sillHeight: 0, offset: 1, swing: 'INWARD_LEFT' as const }] };
  const sceneOf = (productId: string) => ({ openings: [{ openingId: 'so', productId }] });
  it('true only for a POCKET product fitted to a door of that structure', () => {
    const products = { p1: pocket, h1: hinged };
    expect(pocketDoorOnStructure(room, sceneOf('p1'), products, 'w1')).toBe(true);
    expect(pocketDoorOnStructure(room, sceneOf('p1'), products, 'w2')).toBe(false);
    expect(pocketDoorOnStructure(room, sceneOf('h1'), products, 'w1')).toBe(false);
    expect(pocketDoorOnStructure(room, { openings: [] }, products, 'w1')).toBe(false);
  });
  it('newBlockIssues keeps only blocking issues the room did not have', () => {
    const a = { code: 'STRUCTURE_COLLISION', severity: 'BLOCK', itemIds: ['x'] };
    const b = { code: 'STRUCTURE_COLLISION', severity: 'BLOCK', itemIds: ['y'] };
    const w = { code: 'SOMETHING', severity: 'WARNING', itemIds: ['z'] };
    expect(newBlockIssues({ issues: [a] }, { issues: [a, b, w] })).toEqual([b]);
    expect(newBlockIssues({ issues: [] }, { issues: [w] })).toEqual([]);
  });
});

describe('the face choice (CV2-16g1b-1c)', () => {
  const barn = slideSpecOf(product('SLIDING', 'SURFACE'))!;
  const pocket = slideSpecOf(product('SLIDING', 'POCKET'))!;
  const interior = { id: 'o', structureId: 'iw' };
  const outer = { id: 'o', wallIndex: 0 };

  it('only a SURFACE door on an interior wall has it', () => {
    expect(slideFaceChoice(barn, interior)).toBe(true);
    expect(slideFaceChoice(barn, outer)).toBe(false);
    expect(slideFaceChoice(pocket, interior)).toBe(false);
    expect(slideFaceChoice(slideSpecOf(product('SLIDING', 'IN_FRAME')), interior)).toBe(false);
    expect(slideFaceChoice(null, interior)).toBe(false);
  });
  it('OUTWARD_* is face 1, everything else face 0', () => {
    expect(faceOfSwing('OUTWARD_LEFT')).toBe(1);
    expect(faceOfSwing('OUTWARD_RIGHT')).toBe(1);
    for (const swing of ['INWARD_LEFT', 'INWARD_RIGHT', 'NONE']) expect(faceOfSwing(swing)).toBe(0);
  });
  it('a face button keeps the effective side (the swing\'s, else the stack hint, else LEFT) and is a no-op on the face already set', () => {
    expect(faceAction('INWARD_RIGHT', 1, barn)).toBe('OUTWARD_RIGHT');
    expect(faceAction('INWARD_LEFT', 1, barn)).toBe('OUTWARD_LEFT');
    expect(faceAction('OUTWARD_RIGHT', 0, barn)).toBe('INWARD_RIGHT');
    expect(faceAction('OUTWARD_LEFT', 1, barn)).toBeNull();
    expect(faceAction('INWARD_LEFT', 0, barn)).toBeNull();
    // NONE: sets the face and the effective side (LEFT from the stack hint)
    expect(faceAction('NONE', 0, barn)).toBe('INWARD_LEFT');
    expect(faceAction('NONE', 1, barn)).toBe('OUTWARD_LEFT');
    expect(faceAction('NONE', 1, { stackHint: 'RIGHT' })).toBe('OUTWARD_RIGHT');
    expect(faceAction('NONE', 1, { stackHint: null })).toBe('OUTWARD_LEFT');
  });
  it('a side button keeps the face only with the face choice; without it the old INWARD-only behaviour stays', () => {
    expect(stackSideAction('OUTWARD_LEFT', 'RIGHT', true)).toBe('OUTWARD_RIGHT');
    expect(stackSideAction('INWARD_LEFT', 'RIGHT', true)).toBe('INWARD_RIGHT');
    expect(stackSideAction('OUTWARD_LEFT', 'LEFT', true)).toBeNull();
    expect(stackSideAction('NONE', 'LEFT', true)).toBe('INWARD_LEFT');
    // no face choice: as in 1b-UI (an OUTWARD door counts as the same side, the other side saves INWARD)
    expect(stackSideAction('OUTWARD_LEFT', 'LEFT')).toBeNull();
    expect(stackSideAction('OUTWARD_LEFT', 'RIGHT')).toBe('INWARD_RIGHT');
    expect(stackSideAction('NONE', 'RIGHT')).toBe('INWARD_RIGHT');
  });
  it('the side labels are viewer-relative: flipped on face 1 only, with the face choice, and an involution', () => {
    for (const swing of ['INWARD_LEFT', 'INWARD_RIGHT', 'NONE']) {
      expect(flipSideForFace('LEFT', swing, true)).toBe('LEFT');
      expect(flipSideForFace('RIGHT', swing, true)).toBe('RIGHT');
    }
    for (const swing of ['OUTWARD_LEFT', 'OUTWARD_RIGHT']) {
      expect(flipSideForFace('LEFT', swing, true)).toBe('RIGHT');
      expect(flipSideForFace('RIGHT', swing, true)).toBe('LEFT');
      expect(flipSideForFace(flipSideForFace('LEFT', swing, true), swing, true)).toBe('LEFT');
      // no face choice (an outer wall, POCKET, ...): the identity, as in 1b-UI
      expect(flipSideForFace('LEFT', swing, false)).toBe('LEFT');
    }
  });
  it('a face button is pressed exactly when its action is a no-op (NONE: pressed nowhere, acts)', () => {
    for (const swing of ['NONE', 'INWARD_LEFT', 'INWARD_RIGHT', 'OUTWARD_LEFT', 'OUTWARD_RIGHT'])
      for (const face of [0, 1] as const) expect(faceButtonPressed(swing, face), `${swing}/${face}`).toBe(faceAction(swing, face, barn) === null);
    expect(faceButtonPressed('NONE', 0)).toBe(false);
  });
});
