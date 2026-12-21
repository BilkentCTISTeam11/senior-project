import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { boxesGlb } from './__fixtures__/oc21-glb';
import { frameOfBuild, OVERLAY_EDGE, OVERLAY_MAX_PIXEL_TESTS, overlayRaster, renderOverlay, type OverlayCamera, type OverlayRaster } from './agent-overlay';
import { glbPartMeshes } from './agent-thickness';
import { cameraOf, focalOf, projectPoint, startOf } from './frame-camera';

/**
 * OC-27 D (spec §5.0h): the outline of a build over a photo from the photo's camera. Synthetic boxes on the script's axes and a
 * camera made with the solve's own conventions (`startOf`, `cameraOf`), so the projection is checked against `projectPoint`.
 */
const BOX = { W: 800, D: 600, H: 750 };
const SIZE = { width: 1536, height: 2048 };
const ASPECT = SIZE.width / SIZE.height;
const camAt = (yaw: number, pitch: number, dist = 2200): OverlayCamera =>
  cameraOf(startOf({ width: BOX.W, depth: BOX.D, height: BOX.H }, yaw, pitch, dist), focalOf(26, ASPECT), ASPECT);
const body = { name: 'body', material: 'fabric', boxes: [{ min: [-400, -300, 300], max: [400, 300, 750] } as { min: [number, number, number]; max: [number, number, number] }] };
const leg = { name: 'leg', material: 'wood', boxes: [{ min: [-380, -280, 0], max: [-340, -240, 300] } as { min: [number, number, number]; max: [number, number, number] }] };
const front = { name: 'front_panel', material: 'wood', boxes: [{ min: [-200, -320, 400], max: [200, -300, 600] } as { min: [number, number, number]; max: [number, number, number] }] };
const meshes = (parts = [body, leg]) => glbPartMeshes(boxesGlb(parts))!;
const rasterOf = (...args: Parameters<typeof overlayRaster>): OverlayRaster => {
  const out = overlayRaster(...args);
  if (!out || out === 'TOO_COMPLEX') throw new Error(`no raster: ${out}`);
  return out;
};

describe('OC-27 D: the build in the solve\'s box frame', () => {
  it('is a proper rotation: centre x to W/2, the front (-D/2) to z = D, up to y', () => {
    expect(frameOfBuild(0, -BOX.D / 2, 0, BOX)).toEqual({ x: BOX.W / 2, y: 0, z: BOX.D });
    expect(frameOfBuild(-BOX.W / 2, BOX.D / 2, BOX.H, BOX)).toEqual({ x: 0, y: BOX.H, z: 0 });
    // The images of the unit axes: x -> x, y -> -z, z -> y; their determinant is +1.
    const o = frameOfBuild(0, 0, 0, BOX);
    const ax = [frameOfBuild(1, 0, 0, BOX), frameOfBuild(0, 1, 0, BOX), frameOfBuild(0, 0, 1, BOX)].map((p) => [p.x - o.x, p.y - o.y, p.z - o.z]);
    const [a, b, c] = ax as [number[], number[], number[]];
    const det = a[0]! * (b[1]! * c[2]! - b[2]! * c[1]!) - a[1]! * (b[0]! * c[2]! - b[2]! * c[0]!) + a[2]! * (b[0]! * c[1]! - b[1]! * c[0]!);
    expect(det).toBe(1);
  });
});

describe('OC-27 D: the raster', () => {
  it('cuts the photo to the build, scales its longer side to the edge, and outlines the build where projectPoint puts it', () => {
    const cam = camAt(0, 25);
    const raster = rasterOf(meshes(), cam, BOX, SIZE, 400);
    expect(Math.max(raster.width, raster.height)).toBe(400);
    expect(raster.covered).toBeGreaterThan(1000);
    // The body's top front corners, projected by the solve's own function, fall on an outer outline pixel (within 2 px).
    for (const corner of [frameOfBuild(-400, -300, 750, BOX), frameOfBuild(400, -300, 750, BOX)]) {
      const p = projectPoint(cam, corner);
      const x = Math.round(((p.X * SIZE.height) - raster.crop.left) * (raster.width / raster.crop.width));
      const y = Math.round(((p.Y * SIZE.height) - raster.crop.top) * (raster.height / raster.crop.height));
      let near = false;
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) if (raster.outline[(y + dy) * raster.width + (x + dx)] === 1) near = true;
      expect(near).toBe(true);
    }
    // The middle of the body is covered and not on any outline.
    const mid = projectPoint(cam, frameOfBuild(0, -300, 520, BOX));
    const mx = Math.round(((mid.X * SIZE.height) - raster.crop.left) * (raster.width / raster.crop.width));
    const my = Math.round(((mid.Y * SIZE.height) - raster.crop.top) * (raster.height / raster.crop.height));
    expect(raster.outline[my * raster.width + mx]).toBe(0);
  });

  it('draws an inner outline (yellow) where a part lies in front of another, and none inside a single part', () => {
    const with2 = rasterOf(meshes([body, front]), camAt(0, 10), BOX, SIZE, 400);
    // A face seen at a grazing angle is not a fold (a face only a pixel or two high may still read as one).
    const alone = rasterOf(meshes([body]), camAt(0, 25), BOX, SIZE, 400);
    expect(with2.outline.filter((kind) => kind === 2).length).toBeGreaterThan(100);
    expect(alone.outline.filter((kind) => kind === 2).length).toBe(0);
  });

  it('a part hidden behind another leaves no outline of its own', () => {
    const hidden = { name: 'hidden', material: 'wood', boxes: [{ min: [-100, 100, 400], max: [100, 200, 500] } as { min: [number, number, number]; max: [number, number, number] }] };
    const a = rasterOf(meshes([body]), camAt(0, 5), BOX, SIZE, 400);
    const b = rasterOf(meshes([body, hidden]), camAt(0, 5), BOX, SIZE, 400);
    expect(Buffer.from(b.outline)).toEqual(Buffer.from(a.outline));
  });

  it('is null when the build lies behind the camera or outside the photo', () => {
    const behind = { ...camAt(0, 20), yawDeg: 180 };
    expect(overlayRaster(meshes(), behind, BOX, SIZE, 400)).toBeNull();
    const aside = { ...camAt(0, 20), yawDeg: 60 };
    expect(overlayRaster(meshes(), aside, BOX, SIZE, 400)).toBeNull();
  });
});

describe('OC-27 D: the image', () => {
  it('is one JPEG at most OVERLAY_EDGE on its longer side, the same bytes every time, with the outline in magenta', async () => {
    const photo = await sharp({ create: { width: SIZE.width, height: SIZE.height, channels: 3, background: { r: 120, g: 110, b: 100 } } }).jpeg({ quality: 90 }).toBuffer();
    const glb = boxesGlb([body, leg]);
    const one = await renderOverlay(photo, glb, camAt(0, 25), BOX, SIZE);
    const two = await renderOverlay(photo, glb, camAt(0, 25), BOX, SIZE);
    if ('why' in one || 'why' in two) throw new Error('not drawn');
    expect(one.sha256).toBe(two.sha256);
    const meta = await sharp(one.jpeg).metadata();
    expect(Math.max(meta.width!, meta.height!)).toBe(OVERLAY_EDGE);
    const { data, info } = await sharp(one.jpeg).raw().toBuffer({ resolveWithObject: true });
    let magenta = 0;
    for (let i = 0; i < data.length; i += info.channels) if (data[i]! > 200 && data[i + 1]! < 90 && data[i + 2]! > 160) magenta += 1;
    expect(magenta).toBeGreaterThan(200);
  });

  it('gives a reason, never an image, for a GLB it cannot read and for a build too costly to draw', async () => {
    const photo = await sharp({ create: { width: 64, height: 64, channels: 3, background: { r: 0, g: 0, b: 0 } } }).jpeg().toBuffer();
    expect(await renderOverlay(photo, Buffer.from('not a glb'), camAt(0, 25), BOX, { width: 64, height: 64 })).toEqual({ why: 'the build file could not be read' });
    // Code review: many large overlapping triangles would block the API's thread; past the bound there is no raster.
    const many = Array.from({ length: 2000 }, () => ({ min: [-400, -300, 0], max: [400, 300, 750] } as { min: [number, number, number]; max: [number, number, number] }));
    const heavy = glbPartMeshes(boxesGlb([{ name: 'slab', material: 'wood', boxes: many }]))!;
    const t0 = performance.now();
    expect(overlayRaster(heavy, camAt(0, 25), BOX, SIZE, OVERLAY_EDGE)).toBe('TOO_COMPLEX');
    expect(performance.now() - t0).toBeLessThan(2000);
    expect(OVERLAY_MAX_PIXEL_TESTS).toBe(20_000_000);
  });
});
