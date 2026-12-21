/**
 * OC-27 D (spec §5.0h, `sc-4e`): the build's outline drawn over the FRONT photo from that photo's own camera (`agent-marks.ts`
 * solves it from the points the agent marks in `measure`). Pure geometry and a small z-buffer: every triangle of the build
 * is projected with the photo's camera and drawn with its part's number and depth; a pixel whose neighbour shows another part
 * (or nothing) is on an outline. The outline is drawn on the photo, cut to the product and scaled down. No Blender, no font.
 */
import sharp from 'sharp';
import type { PhotoCamera } from './frame-camera';
import { axesOf } from './frame-camera';
import { glbPartMeshes, type PartMesh } from './agent-thickness';
import { sha256Hex } from './agent-tools';

/** The camera as an overlay needs it (a fitted `PhotoCamera`, or the numbers an image reference carries). */
export type OverlayCamera = Pick<PhotoCamera, 'yawDeg' | 'pitchDeg' | 'rollDeg' | 'focal' | 'at' | 'aspect'>;
/** The declared box, mm. */
export interface OverlayBox { W: number; D: number; H: number }

/**
 * A point of the build (the script's axes: mm, x across with the centre at 0, y depth with the front at -D/2, z up from the
 * floor) in the box frame the cameras are solved in (corner origin, x across, y up, the front at z = D): a proper rotation.
 */
export const frameOfBuild = (x: number, y: number, z: number, box: OverlayBox): { x: number; y: number; z: number } => ({ x: x + box.W / 2, y: z, z: box.D / 2 - y });

/** One panel's raster: where it is cut from the photo (original px) and the outline at the output size. */
export interface OverlayRaster {
  crop: { left: number; top: number; width: number; height: number };
  width: number;
  height: number;
  /** Per output pixel: 0 none, 1 the build's outer outline (against the background), 2 an inner one (between parts or folds). */
  outline: Uint8Array;
  /** How many pixels of the output the build covers. */
  covered: number;
}

/** The near plane, mm: a triangle with a corner nearer than this to the camera (or behind it) is left out. */
const NEAR_MM = 50;
/** An inner outline also where one part folds behind itself by more than this share of the depth (a rim over its own wall). */
const DEPTH_STEP = 0.04;

/**
 * The most pixel tests a raster may make (the triangles' clamped bounding boxes summed): the API's thread draws it, and a
 * build of many long slivers would otherwise take seconds (code review). A well-tessellated build of 20k triangles takes
 * well under 1 % of it.
 */
export const OVERLAY_MAX_PIXEL_TESTS = 20_000_000;

/**
 * The build projected with `cam` onto a photo of `size` (original px), cut to the build's own projected extent with `margin`
 * of it around, scaled so its longer side is `edge` px, and its outlines found. Null when nothing of the build lies in front
 * of the camera and inside the photo; 'TOO_COMPLEX' past `OVERLAY_MAX_PIXEL_TESTS`. A camera that passed the front gates
 * stands metres away, so two edge cases are not handled: the photo's border is drawn as an outer outline where the build is
 * cut off by it, and a triangle crossing the near plane is left out whole.
 */
export function overlayRaster(meshes: readonly PartMesh[], cam: OverlayCamera, box: OverlayBox, size: { width: number; height: number }, edge: number, margin = 0.08): OverlayRaster | 'TOO_COMPLEX' | null {
  const { r, u, f } = axesOf(cam.yawDeg, cam.pitchDeg, cam.rollDeg);
  const px = size.height; // image units are the photo's height
  const tris: { part: number; p: Float64Array }[] = [];
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [part, mesh] of meshes.entries()) {
    const n = mesh.tri.length / 9;
    const p = new Float64Array(n * 9);
    let kept = 0;
    for (let t = 0; t < n; t++) {
      let ok = true;
      for (let k = 0; k < 3; k++) {
        const at = frameOfBuild(mesh.tri[t * 9 + k * 3]!, mesh.tri[t * 9 + k * 3 + 1]!, mesh.tri[t * 9 + k * 3 + 2]!, box);
        const d = { x: at.x - cam.at.x, y: at.y - cam.at.y, z: at.z - cam.at.z };
        const depth = f.x * d.x + f.y * d.y + f.z * d.z;
        if (!(depth > NEAR_MM)) { ok = false; break; }
        const X = (cam.aspect / 2 + (cam.focal * (r.x * d.x + r.y * d.y + r.z * d.z)) / depth) * px;
        const Y = (0.5 - (cam.focal * (u.x * d.x + u.y * d.y + u.z * d.z)) / depth) * px;
        p[kept * 9 + k * 3] = X;
        p[kept * 9 + k * 3 + 1] = Y;
        p[kept * 9 + k * 3 + 2] = depth;
      }
      if (!ok) continue;
      for (let k = 0; k < 3; k++) {
        minX = Math.min(minX, p[kept * 9 + k * 3]!); maxX = Math.max(maxX, p[kept * 9 + k * 3]!);
        minY = Math.min(minY, p[kept * 9 + k * 3 + 1]!); maxY = Math.max(maxY, p[kept * 9 + k * 3 + 1]!);
      }
      kept += 1;
    }
    if (kept > 0) tris.push({ part: part + 1, p: p.subarray(0, kept * 9) });
  }
  if (tris.length === 0 || !(maxX > 0 && maxY > 0 && minX < size.width && minY < size.height)) return null;
  const pad = margin * Math.max(maxX - minX, maxY - minY);
  const left = Math.max(0, Math.floor(minX - pad)), top = Math.max(0, Math.floor(minY - pad));
  const right = Math.min(size.width, Math.ceil(maxX + pad)), bottom = Math.min(size.height, Math.ceil(maxY + pad));
  if (right - left < 8 || bottom - top < 8) return null;
  const crop = { left, top, width: right - left, height: bottom - top };
  const scale = Math.min(1, edge / Math.max(crop.width, crop.height));
  const width = Math.max(1, Math.round(crop.width * scale)), height = Math.max(1, Math.round(crop.height * scale));
  const sx = width / crop.width, sy = height / crop.height;
  let tests = 0;
  for (const { p } of tris) {
    for (let t = 0; t < p.length / 9; t++) {
      const xs = [p[t * 9]!, p[t * 9 + 3]!, p[t * 9 + 6]!].map((v) => Math.min(width, Math.max(0, (v - left) * sx)));
      const ys = [p[t * 9 + 1]!, p[t * 9 + 4]!, p[t * 9 + 7]!].map((v) => Math.min(height, Math.max(0, (v - top) * sy)));
      tests += (Math.max(...xs) - Math.min(...xs) + 1) * (Math.max(...ys) - Math.min(...ys) + 1);
    }
    if (tests > OVERLAY_MAX_PIXEL_TESTS) return 'TOO_COMPLEX';
  }
  const id = new Uint16Array(width * height);
  const zb = new Float64Array(width * height).fill(Infinity);
  for (const { part, p } of tris) {
    for (let t = 0; t < p.length / 9; t++) {
      const ax = (p[t * 9]! - left) * sx, ay = (p[t * 9 + 1]! - top) * sy, az = p[t * 9 + 2]!;
      const bx = (p[t * 9 + 3]! - left) * sx, by = (p[t * 9 + 4]! - top) * sy, bz = p[t * 9 + 5]!;
      const cx = (p[t * 9 + 6]! - left) * sx, cy = (p[t * 9 + 7]! - top) * sy, cz = p[t * 9 + 8]!;
      const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
      if (!(Math.abs(area) > 1e-9)) continue;
      const x0 = Math.max(0, Math.floor(Math.min(ax, bx, cx))), x1 = Math.min(width - 1, Math.ceil(Math.max(ax, bx, cx)));
      const y0 = Math.max(0, Math.floor(Math.min(ay, by, cy))), y1 = Math.min(height - 1, Math.ceil(Math.max(ay, by, cy)));
      for (let y = y0; y <= y1; y++) {
        const qy = y + 0.5;
        for (let x = x0; x <= x1; x++) {
          const qx = x + 0.5;
          const w0 = ((bx - qx) * (cy - qy) - (by - qy) * (cx - qx)) / area;
          const w1 = ((cx - qx) * (ay - qy) - (cy - qy) * (ax - qx)) / area;
          const w2 = 1 - w0 - w1;
          if (w0 < 0 || w1 < 0 || w2 < 0) continue;
          // Perspective-correct depth: 1/z interpolates linearly on the image.
          const z = 1 / (w0 / az + w1 / bz + w2 / cz);
          const at = y * width + x;
          if (z < zb[at]!) { zb[at] = z; id[at] = part; }
        }
      }
    }
  }
  const outline = new Uint8Array(width * height);
  let covered = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const at = y * width + x;
      const a = id[at]!;
      if (a === 0) continue;
      covered += 1;
      let kind = 0;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) { kind = 1; break; }
        const b = id[ny * width + nx]!;
        if (b === 0) { kind = 1; break; }
        // An inner outline is drawn on the nearer side only, so it is one pixel wide.
        const za = zb[at]!, zn = zb[ny * width + nx]!;
        if (b !== a && za < zn) kind = 2;
        else if (b === a && zn - za > DEPTH_STEP * za) {
          // A fold, not a face seen at a grazing angle: the jump is far larger than the depth's own step on the near side.
          const bx = x - dx, by = y - dy;
          const fx = nx + dx, fy = ny + dy;
          const step = (px: number, py: number, z: number): number => (px >= 0 && py >= 0 && px < width && py < height && id[py * width + px] === a ? Math.abs(z - zb[py * width + px]!) : 0);
          // The local step on both sides: a grazing face's own steps are as large as the jump into it.
          if (zn - za > 4 * Math.max(step(bx, by, za), step(fx, fy, zn)) + 1) kind = 2;
        }
      }
      outline[at] = kind;
    }
  }
  return { crop, width, height, outline, covered };
}

/** The outline's colours: magenta for the outer outline, yellow for the inner ones (both read on wood, fabric and white walls). */
const OUTER: readonly [number, number, number] = [255, 0, 220];
const INNER: readonly [number, number, number] = [255, 235, 0];
/** JPEG quality of an overlay (as a zoom's). */
export const OVERLAY_JPEG_QUALITY = 82;

/** One panel: the stored photo cut and scaled as the raster says, its outlines drawn in. Raw RGB. */
export async function overlayPanel(stored: Buffer, raster: OverlayRaster): Promise<{ data: Buffer; width: number; height: number }> {
  const photo = await sharp(stored).removeAlpha().extract(raster.crop).resize({ width: raster.width, height: raster.height, fit: 'fill', kernel: 'lanczos3' }).raw()
    .toBuffer({ resolveWithObject: true });
  const data = Buffer.from(photo.data);
  const channels = photo.info.channels;
  for (let i = 0; i < raster.outline.length; i++) {
    const kind = raster.outline[i]!;
    if (kind === 0) continue;
    const colour = kind === 1 ? OUTER : INNER;
    for (let c = 0; c < 3; c++) data[i * channels + c] = colour[c]!;
  }
  return { data, width: raster.width, height: raster.height };
}

/** Panels side by side on a dark ground (a 6-px gap), as one JPEG (sc-4e draws one: the front photo). Deterministic for the same input. */
export async function overlayImage(panels: readonly { data: Buffer; width: number; height: number }[]): Promise<Buffer> {
  const gap = 6;
  const width = panels.reduce((sum, panel) => sum + panel.width, 0) + gap * Math.max(0, panels.length - 1);
  const height = Math.max(...panels.map((panel) => panel.height));
  let left = 0;
  const layers = panels.map((panel) => {
    const layer = { input: panel.data, raw: { width: panel.width, height: panel.height, channels: 3 as const }, left, top: 0 };
    left += panel.width + gap;
    return layer;
  });
  return sharp({ create: { width, height, channels: 3, background: { r: 24, g: 24, b: 24 } } }).composite(layers)
    // No chroma subsampling: a one-pixel coloured line keeps its colour.
    .jpeg({ quality: OVERLAY_JPEG_QUALITY, chromaSubsampling: '4:4:4' }).toBuffer();
}

/** The overlay's longer side, px: the product fills it (about 500 image tokens). */
export const OVERLAY_EDGE = 640;

/**
 * The whole overlay of one build over one photo: the build's meshes from its GLB, the raster, the panel, the JPEG and its
 * sha. Null when the GLB cannot be read or nothing of the build falls in the photo. Deterministic for the same input, so an
 * image reference re-draws the same bytes (a different sha is only a cache miss, as for a zoom).
 */
export async function renderOverlay(stored: Buffer, glb: Uint8Array, cam: OverlayCamera, box: OverlayBox, size: { width: number; height: number }): Promise<{ jpeg: Buffer; sha256: string } | { why: string }> {
  const skipped: string[] = [];
  const meshes = glbPartMeshes(glb, (name) => skipped.push(name));
  if (!meshes) return { why: 'the build file could not be read' };
  // A part left out would be missing from the outline, and the agent might add it again: no outline instead.
  if (skipped.length > 0) return { why: `${skipped.length} part(s) of the build could not be read for the outline` };
  const raster = overlayRaster(meshes, cam, box, size, OVERLAY_EDGE);
  if (raster === 'TOO_COMPLEX') return { why: 'the build has too many long, thin triangles to draw quickly' };
  if (!raster || raster.covered === 0) return { why: 'the build does not fall inside the photo from its camera' };
  const jpeg = await overlayImage([await overlayPanel(stored, raster)]);
  return { jpeg, sha256: sha256Hex(jpeg) };
}
