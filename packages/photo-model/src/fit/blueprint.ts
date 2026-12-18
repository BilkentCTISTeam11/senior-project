/**
 * OC-12 S3: a fitted template → the existing blueprint → the existing builder and GLB writer. A box part is a blueprint
 * box; a tube part is one round cylinder per segment of its path, its two outer ends pushed out by the radius (the fitted
 * tube's round caps). Colours: the material preset's neutral colour unless the caller gives one per part (S5: from the photos).
 * Nothing here invents geometry: the parts are exactly the fitted ones.
 */
import { blueprintSchema, buildBlueprint, type Blueprint, type BlueprintBuild, type BlueprintRole, type MaterialPreset, type ShapeClass } from '@keyif/scene-engine/blueprint';
import { blueprintGlb } from '../glb.js';
import type { FitReport, FitReportPart } from './fit.js';
import type { FitPartRole, FitTemplateId } from './templates.js';
import type { FitSlab, FitVec3 } from './primitives.js';

/** A plain colour per preset (sRGB), used when no colour was measured for a part. */
export const FIT_PRESET_COLOURS: Readonly<Record<MaterialPreset, string>> = {
  wood_matte: '#8a6a4a', wood_satin: '#946f4c', lacquer_matte: '#d8d4cc', lacquer_gloss: '#e4e0d8', melamine: '#d0ccc4',
  fabric: '#8c8a86', leather: '#5a3e2e', plastic: '#c8c8c8', stone: '#a8a49c', metal_chrome: '#d8d8dc',
  metal_brushed: '#b0b0b4', metal_brass: '#b08d57', metal_painted: '#3a3a3c', mirror: '#e8e8ec', glass_clear: '#f4f6f8',
  glass_smoked: '#5a5c60',
};

const ROLE: Readonly<Record<FitPartRole, BlueprintRole>> = {
  runner: 'leg', upright: 'frame', bend: 'frame', arm: 'frame', leg: 'leg', seat: 'cushion', back: 'panel', body: 'body', plinth: 'plinth', door: 'door', cushion: 'cushion',
};
const SHAPE: Readonly<Record<FitTemplateId, ShapeClass>> = {
  cantilever_chair: 'seating', cantilever_chair_v2: 'seating', four_leg_chair: 'seating', box_cabinet: 'case_goods', armchair: 'seating',
};

const v = (p: FitVec3): [number, number, number] => [p.x, p.y, p.z];
const roleOf = (part: FitReportPart): BlueprintRole => ROLE[part.role];

export interface FitBlueprintOptions {
  /** sRGB `#rrggbb` per part id, when a colour was measured; else the preset's colour. */
  colours?: Readonly<Record<string, string>>;
}

/**
 * A slab turned about x (a tilted back) as a row of square bars along its leaning axis, side by side across x. A
 * square bar's flats face ±x and its normal when it lies in a y–z plane (the builder's `squareBarMesh`), its side is the
 * slab's thickness, and its flat ends are the slab's top and bottom; so the row fills the slab exactly, the outer bars
 * flush with its sides and the inner ones overlapping where the width is no whole number of thicknesses. One repeated
 * bar per run of at most 32 (the blueprint's repeat limit).
 */
function slabBars(id: string, role: BlueprintRole, material: string, slab: FitSlab): Blueprint['cylinders'] {
  const [ax, up] = slab.axes;
  if (Math.abs(ax.x - 1) > 1e-9 || Math.abs(ax.y) > 1e-9 || Math.abs(ax.z) > 1e-9) throw new Error(`Slab ${id} must be turned about x only`);
  const [hw, hh, ht] = slab.half;
  const count = Math.max(1, Math.ceil((2 * hw) / (2 * ht)));
  const step = count > 1 ? (2 * hw - 2 * ht) / (count - 1) : 0;
  const x0 = count > 1 ? slab.centre.x - hw + ht : slab.centre.x;
  const half = count > 1 ? ht : Math.min(ht, hw);
  const bars: Blueprint['cylinders'] = [];
  for (let first = 0, run = 0; first < count; first += 32, run++) {
    const n = Math.min(32, count - first);
    const x = x0 + first * step;
    bars.push({
      id: `${id}-r${run}`, role, section: 'square',
      from: [x, slab.centre.y - up.y * hh, slab.centre.z - up.z * hh], to: [x, slab.centre.y + up.y * hh, slab.centre.z + up.z * hh],
      radiusFrom: half, radiusTo: half, material, mirror: 'none', repeat: { count: n, step: [step, 0, 0] },
    });
  }
  return bars;
}

/** The fitted parts as a blueprint (schema-valid; throws if not). */
export function fitToBlueprint(report: FitReport, options: FitBlueprintOptions = {}): Blueprint {
  const materials: Blueprint['materials'] = [];
  const materialId = new Map<string, string>();
  const materialOf = (part: FitReportPart): string => {
    const colour = options.colours?.[part.id] ?? FIT_PRESET_COLOURS[part.material.preset];
    const key = `${part.material.preset}:${colour}`;
    const known = materialId.get(key);
    if (known) return known;
    const id = `m${materials.length + 1}`;
    materials.push({ id, preset: part.material.preset, color: colour, sample: null, swatch: null });
    materialId.set(key, id);
    return id;
  };
  const boxes: Blueprint['boxes'] = [];
  const cylinders: Blueprint['cylinders'] = [];
  for (const part of report.parts) {
    const material = materialOf(part);
    const role = roleOf(part);
    if (part.geometry.kind === 'box') {
      boxes.push({ id: part.id, role, min: v(part.geometry.box.min), max: v(part.geometry.box.max), material, bevel: 0, mirror: 'none',
        repeat: { count: 1, step: [0, 0, 0] }, photo: false });
      continue;
    }
    if (part.geometry.kind === 'slab') {
      cylinders.push(...slabBars(part.id, role, material, part.geometry.slab));
      continue;
    }
    const { path, radius } = part.geometry.tube;
    // The fitted tube has round end caps (its distance is to the path, minus the radius): a flat-capped cylinder reaches as
    // far only when its two outer ends are pushed out by the radius along their segments (a leg then stands on the floor).
    const pushed = path.map((p) => ({ ...p }));
    const outward = (end: number, inner: number) => {
      const a = path[end] as FitVec3;
      const b = path[inner] as FitVec3;
      const d = Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
      if (d > 0) pushed[end] = { x: a.x + ((a.x - b.x) / d) * radius, y: a.y + ((a.y - b.y) / d) * radius, z: a.z + ((a.z - b.z) / d) * radius };
    };
    if (path.length >= 2) {
      outward(0, 1);
      outward(path.length - 1, path.length - 2);
    }
    for (let i = 0; i + 1 < pushed.length; i++) {
      cylinders.push({ id: `${part.id}-s${i}`, role, section: 'round', from: v(pushed[i] as FitVec3), to: v(pushed[i + 1] as FitVec3),
        radiusFrom: radius, radiusTo: radius, material, mirror: 'none', repeat: { count: 1, step: [0, 0, 0] } });
    }
  }
  const blueprint = {
    schemaVersion: 1, summary: `Fitted ${report.template} (OC-12)`, shapeClass: SHAPE[report.template], materials, boxes, cylinders,
    fronts: [], rings: [], panels: [], frontPhoto: null,
    uncertain: report.unseen.length ? [`Not shot: ${report.unseen.join(', ')} (closed by the template)`] : [],
  };
  return blueprintSchema.parse(blueprint);
}

export interface FitGlb {
  glb: Buffer;
  blueprint: Blueprint;
  build: BlueprintBuild;
}

/**
 * OC-12 §20.4: how much deeper than the fitted size the builder's box must be so no turned back is cut back. The builder
 * keeps a bar inside its box by its centre line ± its half-side across the axis, which for a bar leaning by `t` asks
 * half-side · (1 − cos t) more room behind its top than the bar's own corner takes. An armchair's back has its top rear
 * edge on the chair's rear, so without this margin the builder would move it forward by up to that much. The geometry is
 * unchanged: the model's bounds are still the fitted size.
 */
export function fitSlabMargin(report: FitReport): number {
  let margin = 0;
  for (const part of report.parts) {
    if (part.geometry.kind !== 'slab') continue;
    const { axes, half } = part.geometry.slab;
    margin = Math.max(margin, half[2] * (1 - Math.abs(axes[1].y)));
  }
  return margin;
}

/** The fitted parts as a GLB, through the existing builder (declared size = the fitted size, see `fitSlabMargin`) and writer. */
export function fitToGlb(report: FitReport, options: FitBlueprintOptions = {}): FitGlb {
  const blueprint = fitToBlueprint(report, options);
  const build = buildBlueprint(blueprint, { width: report.size.width.fitted, depth: report.size.depth.fitted + 2 * fitSlabMargin(report), height: report.size.height.fitted });
  return { glb: blueprintGlb(blueprint, build), blueprint, build };
}
