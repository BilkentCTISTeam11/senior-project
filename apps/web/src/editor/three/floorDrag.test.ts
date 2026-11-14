import { describe, expect, it } from 'vitest';
import { Ray, Vector3 } from 'three';
import { floorElevationAt } from '@keyif/scene-engine';
import type { RoomDocument } from '@keyif/scene-schema';
import { floorDragHit, type FloorGrab } from './floorDrag';

const rayTo = (from: [number, number, number], to: [number, number, number]) =>
  new Ray(new Vector3(...from), new Vector3(...to).sub(new Vector3(...from)).normalize());

/** Two areas; the one the item climbs onto is NOT the first (the old code read `raisedAreas[0]` only). */
const room: Pick<RoomDocument, 'raisedAreas'> = {
  raisedAreas: [
    { id: 'low', x: 0.5, z: 0, width: 1, depth: 4, elevation: 0.1 },
    { id: 'high', x: 3, z: 0, width: 2, depth: 4, elevation: 0.3 },
  ],
};
const CAMERA: [number, number, number] = [2.5, 7, 8];
const GRAB_HEIGHT = 0.5; // the item is grabbed half a metre above its base

/** One pointer step as the Draggable runs it: follow the ray, request the centre, the store settles the height (floorElevationAt). */
function drag() {
  const item = { x: 2.2, y: 0, z: 2 };
  // grab: the ray hits the point 0.5 m above the item's base, 0.1 m left of the centre
  const grabRay = rayTo(CAMERA, [item.x - 0.1, GRAB_HEIGHT, item.z]);
  const plane0 = grabRay.at((GRAB_HEIGHT - CAMERA[1]) / grabRay.direction.y, new Vector3());
  const grab: FloorGrab = { levelY: item.y, grabHeight: GRAB_HEIGHT, offset: new Vector3(item.x - plane0.x, 0, item.z - plane0.z) };
  const levelChanges: number[] = [];
  const log: string[] = [];
  const reanchorMoves: number[] = [];
  const step = (pointerX: number) => {
    // the pointer aims at the point 0.5 m above the floor at pointerX (a fixed screen height, as with a real mouse)
    const ray = rayTo(CAMERA, [pointerX, GRAB_HEIGHT, 2]);
    const before = item.y;
    const anchored = grab.levelY;
    const px = item.x;
    const pz = item.z;
    const hit = floorDragHit(ray, grab, item);
    if (!hit) throw new Error('no hit');
    item.x = hit.x + grab.offset.x;
    item.z = hit.z + grab.offset.z;
    item.y = floorElevationAt(room, item.x, item.z); // the settle
    if (item.y !== before) levelChanges.push(item.y);
    if (grab.levelY !== anchored) reanchorMoves.push(Math.hypot(item.x - px, item.z - pz));
    log.push(`${pointerX.toFixed(2)}:${item.x.toFixed(3)}:${item.y}`);
  };
  return { item, grab, step, levelChanges, log, reanchorMoves };
}

describe('floorDragHit (LV-8h step 1: the drag plane on every level)', () => {
  it('uses the committed height of the item, also on the second area', () => {
    const d = drag();
    for (let x = 2.1; x <= 4.2; x += 0.01) d.step(x);
    expect(d.item.y).toBe(0.3);
    // the plane is the one at the second area's level, not raisedAreas[0].elevation (0.1) and not the floor
    expect(d.grab.levelY).toBe(0.3);
    const ray = rayTo(CAMERA, [4, 0.3 + GRAB_HEIGHT, 2]);
    const hit = floorDragHit(ray, d.grab, d.item)!;
    expect(hit.y).toBeCloseTo(0.3 + GRAB_HEIGHT, 9);
  });

  it('a sweep across both areas and back changes the level once per edge, never twice in a row', () => {
    const d = drag();
    for (let x = 2.1; x <= 4.6; x += 0.01) d.step(x);
    for (let x = 4.6; x >= 0.2; x -= 0.01) d.step(x);
    // floor -> high (0.3), high -> floor, floor -> low (0.1), low -> floor: one change per committed edge
    expect(d.levelChanges[0], d.log.join(' ')).toBe(0.3);
    expect(d.levelChanges.length, JSON.stringify(d.levelChanges)).toBeLessThanOrEqual(6);
    for (let i = 1; i < d.levelChanges.length; i++) expect(d.levelChanges[i]).not.toBe(d.levelChanges[i - 1]);
  });

  it('keeps the grabbed point under the cursor when the level is committed: the re-anchoring move does not move the item', () => {
    const d = drag();
    let last = d.item.x;
    let biggestJump = 0;
    for (let x = 2.1; x <= 4.2; x += 0.01) {
      d.step(x);
      biggestJump = Math.max(biggestJump, Math.abs(d.item.x - last));
      last = d.item.x;
    }
    expect(d.item.y).toBe(0.3);
    expect(d.reanchorMoves).toHaveLength(1);
    expect(d.reanchorMoves[0]).toBeLessThan(1e-9);
    // a 1 cm pointer step moves the item by about 1 cm everywhere (parallax at the 0.3 m plane is small): no jump when it climbs
    expect(biggestJump).toBeLessThan(0.03);
  });

  it('no flip-flop: 50 identical pointer moves after a climb change nothing', () => {
    const d = drag();
    for (let x = 2.1; x <= 3.4; x += 0.01) d.step(x);
    expect(d.item.y).toBe(0.3);
    const pose = { ...d.item };
    const changes = d.levelChanges.length;
    for (let i = 0; i < 50; i++) d.step(3.4);
    expect(d.levelChanges.length).toBe(changes);
    expect(d.grab.levelY).toBe(0.3);
    expect(d.item.y).toBe(pose.y);
    expect(d.item.x).toBeCloseTo(pose.x, 9);
    expect(d.item.z).toBeCloseTo(pose.z, 9);
  });

  it('a level change committed elsewhere (not by this drag) re-anchors without moving the item', () => {
    const d = drag();
    d.item.y = 0.3; // e.g. the store settled the item onto a level
    const hit = floorDragHit(rayTo(CAMERA, [2.1, 0.8, 2]), d.grab, d.item)!;
    expect(hit.x + d.grab.offset.x).toBeCloseTo(d.item.x, 9);
    expect(hit.z + d.grab.offset.z).toBeCloseTo(d.item.z, 9);
    expect(d.grab.levelY).toBe(0.3);
  });
});
