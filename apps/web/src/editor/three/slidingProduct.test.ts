// @vitest-environment jsdom
import { Box3, Group, MeshStandardMaterial, BoxGeometry, type Object3D, Mesh as ThreeMesh } from 'three';
import { describe, expect, it } from 'vitest';
import { slideTravel } from '@keyif/scene-engine';
import { openingProductPose } from './RoomShell';
import { createSlideRig, doorIsOpen, slidePose, slideSpecOf } from './slidingProduct';
import { roundTrip, slideProduct, syntheticDoorScene } from './slidingTestKit';

// CV2-16g1b-1b-render: the pose of a slide product and the rig that moves the `Slide_*` nodes of a (synthetic) GLB.
const spec = (kind: 'SURFACE' | 'POCKET' | 'IN_FRAME', extra = {}) => slideSpecOf(slideProduct(kind, extra))!;
const named = (root: Object3D, name: string): Object3D => {
  let found: Object3D | undefined;
  root.traverse((o) => {
    if (o.name === name) found = o;
  });
  if (!found) throw Error('no node ' + name);
  return found;
};
const worldCentreX = (object: Object3D): number => {
  object.updateWorldMatrix(true, true);
  return new Box3().setFromObject(object).getCenter(object.position.clone()).x;
};

describe('slideSpecOf', () => {
  it('reads the mode, the outer size and the hole (SURFACE: the clear size, else the outer size)', () => {
    expect(spec('SURFACE')).toMatchObject({ mode: 'SURFACE', outerWidth: 1.0, outerHeight: 2.2, holeWidth: 0.9, slideDepth: 0.095, stackHint: 'LEFT' });
    expect(spec('POCKET')).toMatchObject({ mode: 'POCKET', outerWidth: 0.9, holeWidth: 0.9 });
    // IN_FRAME ignores a clear size that differs from the frame: the hole is the outer size.
    expect(spec('IN_FRAME', { clearWidth: 1.5 })).toMatchObject({ mode: 'IN_FRAME', outerWidth: 1.8, holeWidth: 1.8 });
  });
  it('is null for a hinged door, a window, a NULL-mode SLIDING product and no spec (they render as before)', () => {
    const base = slideProduct('SURFACE');
    expect(slideSpecOf({ ...base, opening: { ...base.opening!, operation: 'SINGLE_LEAF', slideMode: null } })).toBeNull();
    expect(slideSpecOf({ ...base, opening: { ...base.opening!, slideMode: null } })).toBeNull();
    expect(slideSpecOf({ ...base, opening: { ...base.opening!, openingType: 'WINDOW' } })).toBeNull();
    expect(slideSpecOf({ ...base, opening: null })).toBeNull();
    expect(slideSpecOf(undefined)).toBeNull();
  });
  it('falls back to a 0.10 rail depth for a stale row with no positive slide depth', () => {
    expect(spec('SURFACE', { slideDepth: null }).slideDepth).toBe(0.1);
  });
});

describe('slidePose: face 0 and face 1 of an interior wall (CV2-16g1b-1c mirror matrix)', () => {
  it('face 1 mirrors once more in its own frame: mirror = (side != authored) XOR face 1; the along-wall mirror and every other number are unchanged', () => {
    const table: Record<string, [boolean, boolean]> = {};
    for (const face of [0, 1] as const)
      for (const side of ['LEFT', 'RIGHT'] as const) {
        const pose = slidePose(`${face === 0 ? 'INWARD' : 'OUTWARD'}_${side}`, true, spec('SURFACE'), face);
        table[`${face}/${side}`] = [pose.mirror, pose.alongMirror];
        expect(pose.face).toBe(face);
        expect(pose.travel).toBeCloseTo(0.95);
        expect(pose.open).toBe(true);
        expect(pose.anchorZ).toBeCloseTo(-0.05);
      }
    // authored stack-left: LEFT is unmirrored on face 0 and mirrored on face 1 (its +x is -along); RIGHT the other way round
    expect(table).toEqual({ '0/LEFT': [false, false], '0/RIGHT': [true, true], '1/LEFT': [true, false], '1/RIGHT': [false, true] });
  });
  it('follows the stack hint like face 0 (an authored stack-right model flips both)', () => {
    expect(slidePose('OUTWARD_RIGHT', false, spec('SURFACE', { stackHint: 'RIGHT' }), 1)).toMatchObject({ mirror: true, alongMirror: false });
    expect(slidePose('OUTWARD_LEFT', false, spec('SURFACE', { stackHint: 'RIGHT' }), 1)).toMatchObject({ mirror: false, alongMirror: true });
  });
  it('the face defaults to 0 and openingProductPose passes it on; hinged poses have no face', () => {
    expect(slidePose('INWARD_RIGHT', false, spec('SURFACE'))).toMatchObject({ face: 0, mirror: true, alongMirror: true });
    expect(openingProductPose('OUTWARD_LEFT', false, 0.9, 'DOOR', spec('SURFACE'), 1)).toMatchObject({ face: 1, mirror: true });
    expect(openingProductPose('OUTWARD_LEFT', false, 0.9, 'DOOR', spec('SURFACE'))).toMatchObject({ face: 0, mirror: false });
    expect(openingProductPose('OUTWARD_LEFT', true, 0.9)).not.toHaveProperty('face');
  });
});

describe('slidePose (the three modes)', () => {
  it('never pivots or rotates: a slide product returns a slide pose with no hinge and no angle', () => {
    for (const kind of ['SURFACE', 'POCKET', 'IN_FRAME'] as const)
      for (const swing of ['INWARD_LEFT', 'INWARD_RIGHT', 'OUTWARD_LEFT', 'OUTWARD_RIGHT', 'NONE'])
        for (const open of [false, true]) {
          const pose = openingProductPose(swing, open, 0.9, 'DOOR', spec(kind));
          expect(pose.kind).toBe('slide');
          expect(pose).not.toHaveProperty('angle');
          expect(pose).not.toHaveProperty('hingeX');
        }
  });
  it('travel per mode: SURFACE (W+C)/2, POCKET W-0.04, IN_FRAME W/2', () => {
    expect(slidePose('INWARD_LEFT', true, spec('SURFACE')).travel).toBeCloseTo(0.95);
    expect(slidePose('INWARD_LEFT', true, spec('POCKET')).travel).toBeCloseTo(0.86);
    expect(slidePose('INWARD_LEFT', true, spec('IN_FRAME')).travel).toBeCloseTo(0.9);
    expect(slidePose('INWARD_LEFT', true, spec('SURFACE')).travel).toBe(slideTravel('SURFACE', 1.0, 0.9));
  });
  it('mirrors when the opening side differs from the authored (stack-hint) side; OUTWARD is the same side', () => {
    for (const kind of ['SURFACE', 'POCKET', 'IN_FRAME'] as const) {
      expect(slidePose('INWARD_LEFT', false, spec(kind)).mirror).toBe(false);
      expect(slidePose('OUTWARD_LEFT', false, spec(kind)).mirror).toBe(false);
      expect(slidePose('INWARD_RIGHT', false, spec(kind)).mirror).toBe(true);
      expect(slidePose('OUTWARD_RIGHT', false, spec(kind)).mirror).toBe(true);
      // No side: the product's own (LEFT): not mirrored.
      expect(slidePose('NONE', false, spec(kind)).mirror).toBe(false);
      expect(slidePose(undefined, false, spec(kind)).mirror).toBe(false);
    }
    // A product authored stack-RIGHT is the one mirrored for a LEFT stack.
    expect(slidePose('INWARD_LEFT', false, spec('SURFACE', { stackHint: 'RIGHT' })).mirror).toBe(true);
    expect(slidePose('INWARD_RIGHT', false, spec('SURFACE', { stackHint: 'RIGHT' })).mirror).toBe(false);
    // No hint, no swing: LEFT, so a RIGHT swing mirrors.
    expect(slidePose('INWARD_RIGHT', false, spec('SURFACE', { stackHint: null })).mirror).toBe(true);
  });
  it('is open only with a side set (swing != NONE), like the hinged door', () => {
    expect(slidePose('INWARD_LEFT', true, spec('SURFACE')).open).toBe(true);
    expect(slidePose('INWARD_LEFT', false, spec('SURFACE')).open).toBe(false);
    expect(slidePose('INWARD_LEFT', undefined, spec('SURFACE')).open).toBe(false);
    expect(slidePose('NONE', true, spec('SURFACE')).open).toBe(false);
  });
  it('anchors a SURFACE model 0.05 behind the wall face (any wall thickness); POCKET and IN_FRAME stay wall-centred (null)', () => {
    expect(slidePose('INWARD_LEFT', false, spec('SURFACE')).anchorZ).toBeCloseTo(-0.05);
    expect(slidePose('INWARD_LEFT', false, spec('POCKET')).anchorZ).toBeNull();
    expect(slidePose('INWARD_LEFT', false, spec('IN_FRAME')).anchorZ).toBeNull();
  });
  it('a call without a slide spec is still the hinged pose (no kind)', () => {
    expect(openingProductPose('INWARD_RIGHT', true, 1)).toEqual({ hingeX: 0.5, angle: Math.PI / 2, mirror: true });
    expect(openingProductPose('INWARD_RIGHT', true, 1, 'DOOR', null)).toEqual({ hingeX: 0.5, angle: Math.PI / 2, mirror: true });
  });
});

describe('createSlideRig on synthetic GLBs', () => {
  it('SURFACE: Slide_Leaf and Slide_Hanger move by (W+C)/2 along -x from their own translation (x 0.3 here); Guide stays', async () => {
    const root = await roundTrip(syntheticDoorScene('SURFACE'));
    const s = spec('SURFACE');
    const rig = createSlideRig(root, s.mode, slideTravel(s.mode, s.outerWidth, s.holeWidth));
    expect(rig.moves).toBe(true);
    expect(rig.nodes.map((n) => n.name).sort()).toEqual(['Slide_Hanger', 'Slide_Leaf']);
    const leaf = named(root, 'Slide_Leaf');
    const hanger = named(root, 'Slide_Hanger');
    const guide = named(root, 'Guide');
    // The authored translations survive the round trip and are the base.
    expect(leaf.position.x).toBeCloseTo(0.3);
    expect(worldCentreX(leaf)).toBeCloseTo(0);
    rig.set(1);
    expect(leaf.position.x).toBeCloseTo(0.3 - 0.95);
    expect(hanger.position.x).toBeCloseTo(-0.95);
    expect(guide.position.x).toBe(0);
    // The leaf's visible centre moved by exactly the travel: its non-zero node translation is respected, not replaced.
    expect(worldCentreX(leaf)).toBeCloseTo(-0.95);
    rig.set(0.5);
    expect(worldCentreX(leaf)).toBeCloseTo(-0.475);
    rig.set(0);
    expect(leaf.position.x).toBeCloseTo(0.3);
    expect(worldCentreX(leaf)).toBeCloseTo(0);
  });

  it('POCKET: Slide_Leaf moves W-0.04 (0.86); the Strip stays', async () => {
    const root = await roundTrip(syntheticDoorScene('POCKET'));
    const s = spec('POCKET');
    const rig = createSlideRig(root, s.mode, slideTravel(s.mode, s.outerWidth, s.holeWidth));
    rig.set(1);
    expect(worldCentreX(named(root, 'Slide_Leaf'))).toBeCloseTo(-0.86);
    expect(worldCentreX(named(root, 'Strip'))).toBeCloseTo(0);
  });

  it('IN_FRAME: Slide_Panel (written "Slide Panel", sanitised by the loader) moves W/2 = 0.9 over the fixed pane; the Body stays', async () => {
    const root = await roundTrip(syntheticDoorScene('IN_FRAME'));
    const s = spec('IN_FRAME');
    const rig = createSlideRig(root, s.mode, slideTravel(s.mode, s.outerWidth, s.holeWidth));
    expect(rig.nodes.map((n) => n.name)).toEqual(['Slide_Panel']);
    const panel = named(root, 'Slide_Panel');
    expect(panel.position.x).toBeCloseTo(0.45);
    rig.set(1);
    expect(panel.position.x).toBeCloseTo(0.45 - 0.9);
    expect(worldCentreX(named(root, 'GlassMoving'))).toBeCloseTo(-0.45);
    expect(worldCentreX(named(root, 'Body'))).toBeCloseTo(0);
  });

  it('without Slide_* nodes SURFACE and POCKET move the whole model, IN_FRAME and others stay closed', () => {
    const modelOf = () => {
      const root = new Group();
      root.add(new ThreeMesh(new BoxGeometry(1, 2, 0.04), new MeshStandardMaterial()));
      return root;
    };
    const surface = modelOf();
    const surfaceRig = createSlideRig(surface, 'SURFACE', 0.95);
    expect(surfaceRig.nodes).toHaveLength(0);
    expect(surfaceRig.moves).toBe(true);
    surfaceRig.set(1);
    expect(surface.position.x).toBeCloseTo(-0.95);
    surfaceRig.set(0);
    expect(surface.position.x).toBeCloseTo(0);
    const pocket = modelOf();
    createSlideRig(pocket, 'POCKET', 0.86).set(1);
    expect(pocket.position.x).toBeCloseTo(-0.86);
    const frame = modelOf();
    const frameRig = createSlideRig(frame, 'IN_FRAME', 0.9);
    expect(frameRig.moves).toBe(false);
    frameRig.set(1);
    expect(frame.position.x).toBe(0);
  });

  it('a quantised (scaled) parent does not stretch the travel, and a Slide node inside a Slide node moves once', () => {
    const root = new Group();
    const parent = new Group();
    parent.scale.setScalar(0.5);
    const outer = new Group();
    outer.name = 'Slide_Leaf';
    outer.position.x = 0.2;
    const inner = new Group();
    inner.name = 'Slide_Hanger';
    inner.position.x = 0.1;
    outer.add(inner);
    parent.add(outer);
    root.add(parent);
    const rig = createSlideRig(root, 'SURFACE', 0.95);
    expect(rig.nodes).toEqual([outer]);
    rig.set(1);
    // Local move = travel / 0.5; the world move is the travel.
    expect(outer.position.x).toBeCloseTo(0.2 - 1.9);
    expect(inner.position.x).toBeCloseTo(0.1);
    root.updateMatrixWorld(true);
    expect(outer.getWorldPosition(outer.position.clone()).x).toBeCloseTo((0.2 - 1.9) * 0.5);
  });
});

describe('doorIsOpen (a stale openDoors flag)', () => {
  const door = (swing?: string) => ({ id: 'd', swing });
  it('a slide door is open only with a side set; every other door keeps the raw flag', () => {
    const slide = spec('SURFACE');
    expect(doorIsOpen(door('INWARD_LEFT'), slide, { d: true })).toBe(true);
    expect(doorIsOpen(door('OUTWARD_RIGHT'), slide, { d: true })).toBe(true);
    expect(doorIsOpen(door('NONE'), slide, { d: true })).toBe(false);
    expect(doorIsOpen(door(undefined), slide, { d: true })).toBe(false);
    expect(doorIsOpen(door('INWARD_LEFT'), slide, {})).toBe(false);
    // Not a slide product (hinged, NULL-mode, no product): unchanged, even with swing NONE.
    expect(doorIsOpen(door('NONE'), null, { d: true })).toBe(true);
    expect(doorIsOpen(door('INWARD_LEFT'), null, {})).toBe(false);
  });
  it('agrees with the pose rule', () => {
    for (const swing of ['NONE', 'INWARD_LEFT', 'OUTWARD_RIGHT'])
      expect(doorIsOpen(door(swing), spec('IN_FRAME'), { d: true })).toBe(slidePose(swing, true, spec('IN_FRAME')).open);
  });
});
