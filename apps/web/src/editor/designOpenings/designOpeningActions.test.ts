import { beforeEach, describe, expect, it } from 'vitest';
import { emptyScene } from '@keyif/scene-schema';
import { designOf, effectiveRoom } from '@keyif/scene-engine';
import { loadScene, room as flatRoom, state } from '../recessTestKit';
import { useEditorStore } from '../editor.store';
import { resetDesignZoneEditForTests } from '../designZones/designZones.store';
import {
  addToolAvailable,
  alignOpening,
  createOpening,
  deleteOpening,
  nudgeOpening,
  openingsOf,
  releaseOpening,
  rotateOpening,
  setOpeningSize,
  setSplay,
  setWellDepth,
} from './designOpeningActions';
import { resetDesignOpeningEditForTests, useDesignOpeningEdit } from './designOpenings.store';

/** Room 6 x 6, 3 m high; the skylight needs 0.50 m of flat ceiling to the walls and to other openings. */
const depth = () => state().past.length;
const ui = () => useDesignOpeningEdit.getState();
const one = () => openingsOf()[0]!;
const code = () => ui().notice?.code;

beforeEach(() => {
  resetDesignZoneEditForTests();
  resetDesignOpeningEditForTests();
  state().setDragging(false);
  loadScene({ ...emptyScene('r'), items: [] }, [], flatRoom);
  useEditorStore.setState({ ceilingExposure: null });
});

describe('create (one commit, one undo step, 1 cm snap)', () => {
  it('adds a ROOF skylight with the default well, selects it, snaps to 1 cm; undo removes it and the layer key', () => {
    const before = depth();
    const id = createOpening(3.004, 3.006, 1, 1);
    expect(id).not.toBeNull();
    expect(depth()).toBe(before + 1);
    expect(one()).toMatchObject({ kind: 'CEILING_OPENING', host: 'ROOF', x: 3, z: 3.01, width: 1, depth: 1, rotationY: 0, wellDepth: 0.3 });
    expect(ui().selectedId).toBe(id);
    expect(designOf(effectiveRoom(state().room!, state().scene!)).ceilingOpenings).toHaveLength(1);
    state().undo();
    expect(state().scene!.designZones).toBeUndefined();
    state().redo();
    expect(openingsOf()).toHaveLength(1);
  });

  it('refuses with the ENGINE code and stores nothing (no history entry): too close to a wall, outside, too small, overlapping', () => {
    const before = depth();
    expect(createOpening(0.8, 3, 1, 1)).toBeNull(); // 0.30 m of ceiling to the wall
    expect(code()).toBe('CEILING_OPENING_CLEARANCE');
    expect(createOpening(7, 3, 1, 1)).toBeNull();
    expect(code()).toBe('DESIGN_ZONE_OUTSIDE_ROOM');
    expect(createOpening(3, 3, 0.2, 1)).toBeNull();
    expect(code()).toBe('skylightRange');
    expect(depth()).toBe(before);
    expect(openingsOf()).toHaveLength(0);
    createOpening(3, 3, 1, 1);
    expect(createOpening(3.5, 3, 1, 1)).toBeNull();
    expect(code()).toBe('CEILING_OPENING_OVERLAPS_CUT');
    expect(createOpening(4.2, 3, 1, 1)).toBeNull(); // 0.2 m between them: under the 0.50 m clearance
    expect(code()).toBe('CEILING_OPENING_CLEARANCE');
    expect(openingsOf()).toHaveLength(1);
  });

  it('a covered ceiling (the API hint) refuses a new skylight with CEILING_OPENING_NOT_TOP_STOREY; the tool is greyed out for COVERED only', () => {
    useEditorStore.setState({ ceilingExposure: 'COVERED' });
    expect(addToolAvailable('COVERED')).toBe(false);
    expect(addToolAvailable('TOP')).toBe(true);
    expect(addToolAvailable('UNKNOWN')).toBe(true);
    expect(addToolAvailable(null, false)).toBe(false); // an older API cannot say: unavailable
    expect(addToolAvailable(null, true)).toBe(true); // unless the dev override declares the capability
    expect(createOpening(3, 3, 1, 1)).toBeNull();
    expect(code()).toBe('CEILING_OPENING_NOT_TOP_STOREY');
    useEditorStore.setState({ ceilingExposure: 'UNKNOWN' });
    expect(createOpening(3, 3, 1, 1)).not.toBeNull(); // INFO only: "Çatı katı mı?"
  });
});

describe('edit (every change is one commit through the same path)', () => {
  beforeEach(() => void createOpening(3, 3, 1, 1));

  it('a move / resize / rotate release commits once; a refused release reverts and keeps the opening', () => {
    const before = depth();
    expect(releaseOpening(one().id, { x: 3.5, z: 3, width: 1.4, depth: 1, rotationY: 0 })).toBe('committed');
    expect(depth()).toBe(before + 1);
    expect(one()).toMatchObject({ x: 3.5, width: 1.4 });
    expect(releaseOpening(one().id, { x: 0.9, z: 3, width: 1.4, depth: 1, rotationY: 0 })).toBe('reverted');
    expect(code()).toBe('CEILING_OPENING_CLEARANCE');
    expect(one().x).toBe(3.5);
    expect(depth()).toBe(before + 1);
    expect(releaseOpening(one().id, { x: 3.5, z: 3, width: 1.4, depth: 1, rotationY: 0 })).toBe('unchanged');
    state().undo();
    expect(one()).toMatchObject({ x: 3, width: 1 });
  });

  it('typed size in cm; out of 30-300 shows the range text and stores nothing', () => {
    expect(setOpeningSize(one().id, 150, 80)).toBe(true);
    expect(one()).toMatchObject({ width: 1.5, depth: 0.8, x: 3, z: 3 });
    const before = depth();
    expect(setOpeningSize(one().id, 20, 80)).toBe(false);
    expect(code()).toBe('skylightRange');
    expect(setOpeningSize(one().id, 150, 310)).toBe(false);
    expect(depth()).toBe(before);
  });

  it('well height and splay in cm (0 splay removes the key), bounded 0-100', () => {
    expect(setWellDepth(one().id, 60)).toBe(true);
    expect(one().wellDepth).toBe(0.6);
    expect(setSplay(one().id, 25)).toBe(true);
    expect((one() as { splay?: number }).splay).toBe(0.25);
    expect(setSplay(one().id, 0)).toBe(true);
    expect(one()).not.toHaveProperty('splay');
    expect(setWellDepth(one().id, 120)).toBe(false);
    expect(code()).toBe('skylightWell');
    expect(setSplay(one().id, -1)).toBe(false);
    expect(code()).toBe('skylightSplay');
  });

  it('rotates by 15 degrees and aligns to the nearest wall; the rotation is snapped to 0.1 degree', () => {
    expect(rotateOpening(one().id, 15)).toBe(true);
    expect(one().rotationY).toBeCloseTo((15 * Math.PI) / 180, 3);
    expect(alignOpening(one().id)).toBe(true);
    expect(one().rotationY).toBeCloseTo(0, 6);
  });

  it('keyboard nudge: 1 cm, Alt 5 cm, Shift 10 cm, each its own undo step', () => {
    const before = depth();
    nudgeOpening(one().id, 'ArrowRight', { shift: false, alt: false });
    nudgeOpening(one().id, 'ArrowDown', { shift: false, alt: true });
    nudgeOpening(one().id, 'ArrowLeft', { shift: true, alt: false });
    expect(one()).toMatchObject({ x: 2.91, z: 3.05 });
    expect(depth()).toBe(before + 3);
  });

  it('delete removes it (and the layer key when it was the only entry); undo restores it', () => {
    expect(deleteOpening(one().id)).toBe(true);
    expect(state().scene!.designZones).toBeUndefined();
    state().undo();
    expect(openingsOf()).toHaveLength(1);
  });
});

describe('rotation is wrapped and rounded', () => {
  it('stays in (-180, 180] degrees, 0.1 degree steps', () => {
    createOpening(3, 3, 1, 1);
    for (let i = 0; i < 13; i++) rotateOpening(one().id, 15); // 195 degrees
    expect((one().rotationY * 180) / Math.PI).toBeCloseTo(-165, 6);
    expect(one().rotationY).toBeGreaterThan(-Math.PI);
    expect(one().rotationY).toBeLessThanOrEqual(Math.PI);
  });
});
