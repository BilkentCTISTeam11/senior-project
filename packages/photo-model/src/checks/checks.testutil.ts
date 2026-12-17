/**
 * Fixtures of the check tests. Every model here is a draft as a model writes one (whole millimetres from the
 * left-bottom-back corner of the declared box), read by `blueprintFromDraft` and built by `buildBlueprint`: the
 * checks are given the real builder's instances, not lists made by hand.
 */
import sharp from 'sharp';
import { blueprintFromDraft, buildBlueprint, planeAxes, type Blueprint, type BlueprintIssue, type BlueprintSize, type Instance } from '@keyif/scene-engine/blueprint';
import { add, bodiesOf, cross, scale, solidDistance, solidsOf, surfacePoints, unit } from './solids.js';

type P = { x: number; y: number; z: number };
const NO_REPEAT = { count: 1, step: { x: 0, y: 0, z: 0 } };
export const p = (x: number, y: number, z: number): P => ({ x, y, z });

export const MATERIALS = [
  { id: 'wood', preset: 'wood_matte', color: '#a07850', sample: null, swatch: null },
  { id: 'steel', preset: 'metal_painted', color: '#26282a', sample: null, swatch: null },
  { id: 'cloth', preset: 'fabric', color: '#b8a68a', sample: null, swatch: null },
];

export const box = (id: string, min: P, max: P, over: Record<string, unknown> = {}) => ({ id, role: 'body', min, max, material: 'wood', bevel: 0, mirror: 'none', repeat: NO_REPEAT, photo: false, ...over });
export const bar = (id: string, from: P, to: P, radius: number, over: Record<string, unknown> = {}) => ({ id, role: 'leg', section: 'round', from, to, radiusFrom: radius, radiusTo: radius, material: 'steel', mirror: 'none', repeat: NO_REPEAT, ...over });
export const ring = (id: string, centre: P, normal: P, radius: number, tube: number, over: Record<string, unknown> = {}) => ({ id, role: 'frame', centre, normal, radius, tube, ellipse: 1, arcStart: 0, arcEnd: 360, material: 'steel', mirror: 'none', repeat: NO_REPEAT, ...over });
const NO_FILL = { kind: 'solid', layout: 'parallel', count: 0, cordRadius: 0, angle: 0, hub: 0, sag: 0, hubRadius: 0, dome: 0, hubOpen: false };
/** A solid slab: its own shape when `ringId` is null. */
export const slab = (id: string, ringId: string | null, centre: P, normal: P, half: number, thickness: number, over: Record<string, unknown> = {}) => ({
  id, role: 'cushion', ring: ringId, centre, normal, halfWidth: half, halfHeight: half, thickness, fill: NO_FILL, restsOn: null, material: 'cloth', mirror: 'none', repeat: NO_REPEAT, ...over,
});

export interface Built {
  blueprint: Blueprint;
  instances: Instance[];
  issues: BlueprintIssue[];
}

/** A draft through the real reader and the real builder. Throws when the draft cannot be read. */
export function built(parts: { boxes?: unknown[]; cylinders?: unknown[]; rings?: unknown[]; panels?: unknown[]; fronts?: unknown[] }, size: BlueprintSize): Built {
  const draft = { summary: 'a test fixture', shapeClass: 'other', materials: MATERIALS, boxes: [], cylinders: [], fronts: [], rings: [], panels: [], frontPhoto: null, uncertain: [], ...parts };
  const read = blueprintFromDraft(draft, size);
  if (!read.blueprint) throw new Error(`the fixture draft cannot be read: ${read.notes.join('; ')}`);
  const made = buildBlueprint(read.blueprint, size);
  return { blueprint: read.blueprint, instances: made.instances, issues: made.issues };
}

export const SEAT_SIZE: BlueprintSize = { width: 0.82, depth: 0.7, height: 0.8 };
const TILT = p(0, 857, 515);

/**
 * A string chair as the owner's: a tilted hoop on two legs and a back leg, a bowl of cords in it whose spokes meet
 * 150 mm off centre (a lopsided bowl), and a round domed cushion with a rounded edge. `lift` is how far above the
 * hoop's plane the draft places the cushion (mm along the hoop's normal); `restsOn` is what the draft says it lies on.
 */
export function stringChair(lift: number, restsOn: string | null): Built {
  const at = p(410, 450 + lift * 0.857, 350 + lift * 0.515);
  return built(
    {
      cylinders: [bar('side_leg', p(740, 0, 350), p(740, 450, 350), 8, { mirror: 'x' }), bar('back_leg', p(410, 0, 67), p(410, 620, 67), 8)],
      rings: [ring('hoop', p(410, 450, 350), TILT, 330, 15), ring('rim', at, TILT, 185, 25, { role: 'cushion', material: 'cloth' })],
      panels: [
        slab('cushion', 'rim', at, TILT, 185, 50, { fill: { ...NO_FILL, dome: 25 }, restsOn }),
        slab('seat', 'hoop', p(410, 450, 350), TILT, 330, 0, { role: 'panel', material: 'steel', fill: { kind: 'cords', layout: 'radial', count: 48, cordRadius: 4, angle: 90, hub: 150, sag: 220, hubRadius: 35, dome: 0, hubOpen: true } }),
      ],
    },
    SEAT_SIZE,
  );
}

/**
 * The cushion of `chair` as the builder laid it before commit 5cafebb6 (2026-11-14): kept parallel to the hoop and
 * moved along the hoop's normal until its lowest point touches the cords, with no turn. That is the fault plan rule 19
 * names: a rigid cushion that touches a lopsided bowl on one side and floats on the others. The builder can no longer
 * make it, so the cushion and its rim are re-posed here on the real builder's instances.
 */
export function parallelCushion(chair: Built): Instance[] {
  const hoop = chair.blueprint.rings.find((r) => r.id === 'hoop')!;
  const rim = chair.blueprint.rings.find((r) => r.id === 'rim')!;
  const axes = planeAxes(rim.normal)!;
  const normal = unit(cross(planeAxes(hoop.normal)!.u, planeAxes(hoop.normal)!.v));
  const posed = (offset: number): Instance[] =>
    chair.instances.map((instance) =>
      (instance.kind === 'disc' && instance.part === 'cushion') || (instance.kind === 'ring' && instance.part === 'rim')
        ? { ...instance, frame: { centre: add(rim.centre, scale(normal, offset)), u: axes.u, v: axes.v } }
        : instance,
    );
  const clearance = (instances: Instance[]): number => {
    const solids = solidsOf(instances);
    const bodies = bodiesOf(solids, chair.blueprint);
    const cushion = bodies[solids.find((s) => s.part === 'cushion')!.index];
    let least = Infinity;
    for (const solid of solids) {
      if (bodies[solid.index] !== cushion) continue;
      for (const point of surfacePoints(solid)) for (const other of solids) if (other.part === 'seat') least = Math.min(least, solidDistance(other, point.p).d);
    }
    return least;
  };
  // The builder's `REST_GAP`: half a millimetre between a resting panel and the cords.
  let [low, high] = [-0.4, 0.4];
  for (let k = 0; k < 40; k++) {
    const middle = (low + high) / 2;
    if (clearance(posed(middle)) > 0.0005) high = middle;
    else low = middle;
  }
  return posed(high);
}

/** A grey raster from a function of the pixel, as a PNG. */
export async function picture(f: (x: number, y: number) => number, width = 400, height = 400): Promise<Buffer> {
  const pixels = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) pixels.fill(Math.max(0, Math.min(255, Math.round(f(x, y)))), (y * width + x) * 3, (y * width + x) * 3 + 3);
  return sharp(pixels, { raw: { width, height, channels: 3 } }).png().toBuffer();
}

/** Stripes whose lines run at `deg` (from the image's right towards its bottom), `period` pixels apart. */
export const stripes = (deg: number, period: number) => (x: number, y: number) => {
  const across = ((deg - 90) * Math.PI) / 180;
  return 128 + 40 * Math.sin((2 * Math.PI * (x * Math.cos(across) + y * Math.sin(across))) / period);
};

/**
 * A raster made to repeat as the build made tiles until 2026-11-15: faded towards itself shifted by half a tile both
 * ways at once, with one weight (the product of the two directions). Near an edge that shows the shifted copy in
 * full, with its own seam down the tile's middle. Kept here as the fault `PATTERN_SEAM` exists for.
 */
export function productWrap(image: { data: Float32Array; width: number; height: number }): { data: Float32Array; width: number; height: number } {
  const side = image.width;
  const half = side / 2;
  const data = new Float32Array(side * side);
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) {
      const weight = Math.sin((Math.PI * (x + 0.5)) / side) * Math.sin((Math.PI * (y + 0.5)) / side);
      data[y * side + x] = weight * image.data[y * side + x]! + (1 - weight) * image.data[((y + half) % side) * side + ((x + half) % side)]!;
    }
  }
  return { data, width: side, height: side };
}
