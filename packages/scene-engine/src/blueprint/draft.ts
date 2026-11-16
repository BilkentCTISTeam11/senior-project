/**
 * OC-01 — the model-facing side of the blueprint: the JSON Schema a vision model fills (structured output), and the
 * step that turns its answer into a `Blueprint`.
 *
 * A model writes whole millimetres measured from one corner of the measured box (x from the left face, y from the
 * floor, z from the back), with named fields instead of positional arrays: no signs, no decimals, and a shape the
 * schema can enforce. Structured output guarantees shape and enums but no numeric ranges, so ranges are clamped here
 * and every adjustment is returned as a note.
 */
import {
  BLUEPRINT_LIMITS,
  BLUEPRINT_ROLES,
  BLUEPRINT_SCHEMA_VERSION,
  CELL_HANDLE_SIDES,
  CELL_KINDS,
  FRONT_KINDS,
  HANDLE_KINDS,
  HANDLE_SIDES,
  MATERIAL_PRESETS,
  MIRRORS,
  SECTIONS,
  SHAPE_CLASSES,
  blueprintSchema,
  type Blueprint,
  type BlueprintSize,
} from './contracts';

type Json = Record<string, unknown>;

const object = (properties: Json, description?: string): Json => ({
  type: 'object',
  additionalProperties: false,
  required: Object.keys(properties),
  properties,
  ...(description ? { description } : {}),
});
const number = (description: string): Json => ({ type: 'number', description });
const integer = (description: string): Json => ({ type: 'integer', description });
const string = (description: string): Json => ({ type: 'string', description });
const boolean = (description: string): Json => ({ type: 'boolean', description });
const oneOf = (values: readonly string[], description: string): Json => ({ type: 'string', enum: [...values], description });
const list = (items: Json, description: string): Json => ({ type: 'array', items, description });
const nullable = (schema: Json): Json => ({ anyOf: [schema, { type: 'null' }] });
const point = (description: string): Json =>
  object({ x: integer('mm from the left face.'), y: integer('mm above the floor.'), z: integer('mm from the back face.') }, description);
const range = (description: string): Json => object({ min: integer('mm.'), max: integer('mm.') }, description);
const pixel = (description: string): Json =>
  object({ x: number('0..1 from the left edge of the photo.'), y: number('0..1 from the top edge of the photo.') }, description);

const repeat = object(
  {
    count: integer('Copies including the original; 1 means no repeat.'),
    step: object({ x: integer('mm.'), y: integer('mm.'), z: integer('mm.') }, 'Offset between consecutive copies.'),
  },
  'Linear array of this part.',
);
const mirror = oneOf(
  MIRRORS,
  'Twin copies across the centre planes of the box: x = a left/right twin, z = a front/back twin, xz = all four corners.',
);
const role = oneOf(BLUEPRINT_ROLES, 'What this part is on the product.');
const material = string('The id of one entry of `materials`.');

/** The JSON Schema of a blueprint draft. Every property is required; "no value" is null, 0, "none" or an empty array. */
export const BLUEPRINT_DRAFT_SCHEMA: Json = object({
  summary: string('One sentence: what the product is, its main material and colour.'),
  shapeClass: oneOf(SHAPE_CLASSES, 'The family of the product.'),
  materials: list(
    object({
      id: string('Short lowercase id, e.g. "body", "legs".'),
      preset: oneOf(MATERIAL_PRESETS, 'The surface type.'),
      color: string('Base colour as sRGB "#rrggbb", as it looks in even daylight; never from a highlight or a shadow.'),
      sample: nullable(
        object(
          { photo: integer('Index of the photo.'), x: number('0..1 from the left edge.'), y: number('0..1 from the top edge.') },
          'A point inside a well-lit, flat area of this material. Null if no such area is visible.',
        ),
      ),
      swatch: nullable(
        object(
          {
            photo: integer('Index of the photo.'),
            left: number('0..1 from the left edge of the photo.'),
            top: number('0..1 from the top edge.'),
            right: number('0..1 from the left edge.'),
            bottom: number('0..1 from the top edge.'),
            widthMm: integer('How wide that region is on the real product, in mm.'),
            quarterTurn: boolean('True if the pattern must be turned a quarter on the product (grain that runs sideways).'),
          },
          'A region of one photo that shows only this material, flat, sharp and evenly lit, for its pattern: wood grain, weave, leather. Null for plain surfaces, for mirror, glass, chrome and gloss, and when no such region is visible.',
        ),
      ),
    }),
    'Every distinct surface of the product, at most 16.',
  ),
  boxes: list(
    object({
      id: string('Short lowercase id.'),
      role,
      min: point('The left-bottom-back corner.'),
      max: point('The right-top-front corner.'),
      material,
      bevel: integer('Edge radius in mm: 0 for a sharp panel, 5-10 for softened edges, 30-60 for cushions.'),
      mirror,
      repeat,
      photo: boolean('True if the front face of this box should show the front photo (see frontPhoto).'),
    }),
    'Box-shaped parts.',
  ),
  cylinders: list(
    object({
      id: string('Short lowercase id.'),
      role,
      section: oneOf(SECTIONS, 'round, or square for a four-sided bar or leg.'),
      from: point('One end of the axis.'),
      to: point('The other end.'),
      radiusFrom: integer('Radius at `from` in mm (half the side for a square section).'),
      radiusTo: integer('Radius at `to` in mm; differs from radiusFrom for a tapered leg.'),
      material,
      mirror,
      repeat,
    }),
    'Legs, rails and poles. The axis may be slanted (splayed legs).',
  ),
  fronts: list(
    object({
      id: string('Short lowercase id.'),
      x: range('Left and right edge of the area the fronts cover.'),
      y: range('Bottom and top edge of that area.'),
      zFront: integer('z of the outer face of the fronts, in mm from the back face.'),
      thickness: integer('Thickness of a front in mm, usually 18.'),
      columns: list({ type: 'number' }, 'Relative widths of the columns from left to right, e.g. [1, 1, 1] for three equal doors.'),
      rows: list({ type: 'number' }, 'Relative heights of the rows from bottom to top, e.g. [1, 1, 2].'),
      gap: integer('Gap between neighbouring fronts in mm, usually 3.'),
      kind: oneOf(FRONT_KINDS, 'What a cell is unless `cells` says otherwise.'),
      material,
      photo: boolean('True if these fronts should show the front photo.'),
      handle: object({
        kind: oneOf(
          HANDLE_KINDS,
          'bar: a round bar on two posts. knob. edge: a slim flat profile pull that stands off the opening edge of the door. none for handleless fronts and for fronts whose grip is a recess (write that under recesses).',
        ),
        side: oneOf(HANDLE_SIDES, 'Which edge of a door carries the handle; auto pairs doors up from the left.'),
        length: integer('Length of a bar or edge handle in mm, as it is on the product; 0 for a default.'),
        height: integer('Height of the centre of a door handle above the floor in mm; 0 for a default. Drawer handles ignore it.'),
        material,
      }),
      cells: list(
        object({
          column: integer('0-based column, left to right.'),
          row: integer('0-based row, bottom to top.'),
          kind: oneOf(CELL_KINDS, 'open leaves this cell without a front.'),
          material: nullable(string('A different material for this cell (e.g. a mirror door), or null.')),
          handleSide: nullable(oneOf(CELL_HANDLE_SIDES, 'A different handle edge for this cell, or null.')),
        }),
        'Only the cells that differ from the defaults.',
      ),
      frame: nullable(
        object(
          { width: integer('Width of the frame profile in mm, e.g. 20.'), material },
          'Framed fronts: every front of this grid is a frame in this material around a panel of the front\'s own material (a glass or mirror door in an aluminium frame, a panelled door). Null for plain slab fronts.',
        ),
      ),
      recesses: list(
        object({
          x: range('Left and right edge of the sunk area.'),
          y: range('Bottom and top edge of the sunk area.'),
          depth: integer('How deep it is sunk below the surface it is cut into, in mm: 2-4 for a routed line or band, 8-12 for a recessed grip.'),
          material: nullable(string('A different material inside the recess (a metal grip cup), or null to keep the front\'s.')),
        }),
        'Shallow sunk areas on these fronts, in the same mm as everything else: a routed groove or band across a door, a recessed grip, a sunk panel. One entry may run across several fronts. Empty for flat fronts. At most 8.',
      ),
    }),
    'Grids of doors and drawer fronts. Use one grid per group of fronts that share their rows.',
  ),
  frontPhoto: nullable(
    object(
      {
        photo: integer('Index of the photo that shows the front most squarely.'),
        topLeft: pixel('Where the top-left corner of the front face of the measured box is in that photo.'),
        topRight: pixel('The top-right corner.'),
        bottomRight: pixel('The bottom-right corner, on the floor under the right edge.'),
        bottomLeft: pixel('The bottom-left corner, on the floor under the left edge.'),
      },
      'Give this only when one photo shows the whole front almost straight on, unobstructed and evenly lit. Otherwise null.',
    ),
  ),
  uncertain: list(string('A short question to the vendor.'), 'At most 5 things you could not see or had to guess.'),
});

/** A coordinate this close to a face of the measured box, in mm, is meant to be on it. */
const SNAP_MM = 3;
/** A photo corner may overshoot the picture by this share before the front photo is refused. */
const CORNER_SLACK = 0.02;

const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
const arrayOf = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const num = (value: unknown, fallback = 0): number => (typeof value === 'number' && Number.isFinite(value) ? value : fallback);
const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));
/** A photo index, kept small: a number beyond the safe integers would fail the whole blueprint, not only this reference. */
const photoIndex = (value: unknown) => clamp(Math.round(num(value)), 0, 255);
const text = (value: unknown, max: number): string => (typeof value === 'string' ? value.slice(0, max) : '');
const slug = (value: unknown, fallback: string): string => {
  const cleaned = text(value, 200)
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, BLUEPRINT_LIMITS.id);
  return cleaned || fallback;
};
const weightList = (value: unknown): number[] => {
  const weights = arrayOf(value)
    .map((item) => num(item))
    .filter((item) => item > 0)
    .slice(0, BLUEPRINT_LIMITS.gridLines);
  return weights.length ? weights : [1];
};
const metres = (mm: unknown, fallback = 0) => num(mm, fallback) / 1000;

export interface DraftResult {
  /** Null when the answer cannot be made into a blueprint at all. */
  blueprint: Blueprint | null;
  /** What was adjusted or why it failed; safe to show to the model in the next round. */
  notes: string[];
}

/**
 * Turns a model's draft (the parsed JSON of a structured output) into a validated blueprint in the engine's own
 * coordinates: metres, origin at the floor centre of the box of `size`.
 */
export function blueprintFromDraft(draft: unknown, size: BlueprintSize): DraftResult {
  const notes: string[] = [];
  if (!isObject(draft)) return { blueprint: null, notes: ['the answer is not a JSON object'] };
  const box = [size.width * 1000, size.height * 1000, size.depth * 1000] as const;
  /**
   * mm from the corner along `axis` (0 x, 1 y, 2 z) → metres in engine coordinates. A value within a few millimetres
   * of a face is put on it: `low` only onto the face at 0, `high` only onto the far face, so the two ends of a thin
   * part at a face never snap onto each other.
   */
  type Snap = 'none' | 'low' | 'high' | 'both';
  const along = (mm: unknown, axis: 0 | 1 | 2, snap: Snap): number => {
    let value = num(mm);
    if ((snap === 'low' || snap === 'both') && Math.abs(value) <= SNAP_MM) value = 0;
    else if ((snap === 'high' || snap === 'both') && Math.abs(value - box[axis]) <= SNAP_MM) value = box[axis];
    return axis === 1 ? value / 1000 : (value - box[axis] / 2) / 1000;
  };
  const corner = (value: unknown, sides: Snap, upright: Snap): [number, number, number] => {
    const p = isObject(value) ? value : {};
    return [along(p.x, 0, sides), along(p.y, 1, upright), along(p.z, 2, sides)];
  };
  /** Part ids are unique, so an issue names one part and a mirrored copy is told from a second part. */
  const partIds = new Set<string>();
  const partId = (value: unknown, fallback: string): string => {
    const base = slug(value, fallback);
    let id = base;
    for (let n = 2; partIds.has(id); n++) id = `${base.slice(0, BLUEPRINT_LIMITS.id - 4)}_${n}`;
    partIds.add(id);
    return id;
  };
  /** A reference to a material; an empty one becomes a name no material has, which the builder reports and replaces. */
  const materialRef = (value: unknown): string => slug(value, 'unknown');
  const cut = <T>(items: T[], limit: number, label: string): T[] => {
    if (items.length > limit) notes.push(`${label}: ${items.length} entries, only the first ${limit} are used`);
    return items.slice(0, limit);
  };
  const repeatOf = (value: unknown) => {
    const r = isObject(value) ? value : {};
    const step = isObject(r.step) ? r.step : {};
    return {
      count: clamp(Math.round(num(r.count, 1)), 1, BLUEPRINT_LIMITS.repeatCount),
      step: [metres(step.x), metres(step.y), metres(step.z)],
    };
  };
  const span = (value: unknown, axis: 0 | 1): [number, number] => {
    const r = isObject(value) ? value : {};
    return [along(r.min, axis, 'low'), along(r.max, axis, 'high')];
  };

  const usedIds = new Set<string>();
  const materials = cut(arrayOf(draft.materials).filter(isObject), BLUEPRINT_LIMITS.materials, 'materials').map((m, i) => {
    let id = slug(m.id, `material_${i}`);
    while (usedIds.has(id)) id = `${id.slice(0, BLUEPRINT_LIMITS.id - 3)}_${i}`;
    usedIds.add(id);
    const colour = text(m.color, 16).toLowerCase();
    const valid = /^#[0-9a-f]{6}$/.test(colour);
    if (!valid) notes.push(`material ${id}: colour "${colour}" is not #rrggbb, grey is used`);
    const s = isObject(m.sample) ? m.sample : null;
    const w = isObject(m.swatch) ? m.swatch : null;
    const rect = w ? [w.left, w.top, w.right, w.bottom].map((value) => clamp(num(value, NaN), 0, 1)) : [];
    const usable = w !== null && rect.every(Number.isFinite) && rect[2]! - rect[0]! > 0.02 && rect[3]! - rect[1]! > 0.02 && num(w.widthMm) > 0;
    if (w && !usable) notes.push(`material ${id}: the swatch region is empty or has no width, it is not used`);
    return {
      id,
      preset: m.preset,
      color: valid ? colour : '#808080',
      sample: s ? { photo: photoIndex(s.photo), x: clamp(num(s.x), 0, 1), y: clamp(num(s.y), 0, 1) } : null,
      swatch:
        w && usable
          ? { photo: photoIndex(w.photo), rect, width: clamp(metres(w.widthMm), 0.01, 5), quarterTurn: w.quarterTurn === true }
          : null,
    };
  });

  const boxes = cut(arrayOf(draft.boxes).filter(isObject), BLUEPRINT_LIMITS.boxes, 'boxes').map((b, i) => ({
    id: partId(b.id, `box_${i}`),
    role: b.role,
    min: corner(b.min, 'low', 'low'),
    max: corner(b.max, 'high', 'high'),
    material: materialRef(b.material),
    bevel: clamp(metres(b.bevel), 0, BLUEPRINT_LIMITS.maxBevel),
    mirror: b.mirror,
    repeat: repeatOf(b.repeat),
    photo: b.photo === true,
  }));

  // A leg is inset from the sides by its radius, so only its ends snap, and only to the floor and the top.
  const cylinders = cut(arrayOf(draft.cylinders).filter(isObject), BLUEPRINT_LIMITS.cylinders, 'cylinders').map((c, i) => ({
    id: partId(c.id, `cylinder_${i}`),
    role: c.role,
    section: c.section,
    from: corner(c.from, 'none', 'both'),
    to: corner(c.to, 'none', 'both'),
    radiusFrom: clamp(metres(c.radiusFrom), 0, 2),
    radiusTo: clamp(metres(c.radiusTo), 0, 2),
    material: materialRef(c.material),
    mirror: c.mirror,
    repeat: repeatOf(c.repeat),
  }));

  const fronts = cut(arrayOf(draft.fronts).filter(isObject), BLUEPRINT_LIMITS.fronts, 'fronts').map((f, i) => {
    const handle = isObject(f.handle) ? f.handle : {};
    const columns = weightList(f.columns);
    const rows = weightList(f.rows);
    const cells = cut(arrayOf(f.cells).filter(isObject), BLUEPRINT_LIMITS.cells, 'cells')
      .map((c) => ({
        column: Math.round(num(c.column, -1)),
        row: Math.round(num(c.row, -1)),
        kind: c.kind,
        material: c.material === null || c.material === undefined ? null : materialRef(c.material),
        handleSide: c.handleSide ?? null,
      }))
      .filter((c) => c.column >= 0 && c.column < columns.length && c.row >= 0 && c.row < rows.length);
    const id = partId(f.id, `fronts_${i}`);
    const frameWidth = isObject(f.frame) ? metres(f.frame.width) : 0;
    if (isObject(f.frame) && frameWidth <= 0) notes.push(`fronts ${id}: the frame has no width, the fronts are built plain`);
    const frame = isObject(f.frame) && frameWidth > 0 ? { width: clamp(frameWidth, BLUEPRINT_LIMITS.minSize, 0.3), material: materialRef(f.frame.material) } : null;
    // A recess is cut where it is written: its edges are not snapped onto the faces of the box.
    const recesses = cut(
      arrayOf(f.recesses)
        .filter(isObject)
        .map((r) => {
        const rx = isObject(r.x) ? r.x : {};
        const ry = isObject(r.y) ? r.y : {};
          return {
            x: [along(rx.min, 0, 'none'), along(rx.max, 0, 'none')],
            y: [along(ry.min, 1, 'none'), along(ry.max, 1, 'none')],
            depth: clamp(metres(r.depth), 0, 0.05),
            material: r.material === null || r.material === undefined ? null : materialRef(r.material),
          };
        })
        .filter((r) => {
          const usable = r.depth > 0 && Math.abs(r.x[1]! - r.x[0]!) >= BLUEPRINT_LIMITS.minSize && Math.abs(r.y[1]! - r.y[0]!) >= BLUEPRINT_LIMITS.minSize;
          if (!usable) notes.push(`fronts ${id}: a recess without depth or area is left out`);
          return usable;
        }),
      BLUEPRINT_LIMITS.recesses,
      'recesses',
    );
    return {
      id,
      x: span(f.x, 0),
      y: span(f.y, 1),
      zFront: along(f.zFront, 2, 'high'),
      thickness: clamp(metres(f.thickness, 18), BLUEPRINT_LIMITS.minSize, 0.2),
      columns,
      rows,
      gap: clamp(metres(f.gap), 0, 0.05),
      kind: f.kind,
      material: materialRef(f.material),
      photo: f.photo === true,
      handle: {
        kind: handle.kind,
        side: handle.side,
        length: clamp(metres(handle.length), 0, 3),
        height: clamp(metres(handle.height), 0, 4),
        material: materialRef(handle.material),
      },
      cells,
      frame,
      recesses,
    };
  });

  let frontPhoto: { photo: number; corners: number[][] } | null = null;
  if (isObject(draft.frontPhoto)) {
    const fp = draft.frontPhoto;
    const corners = [fp.topLeft, fp.topRight, fp.bottomRight, fp.bottomLeft].map((c) => {
      const p = isObject(c) ? c : {};
      return [num(p.x, NaN), num(p.y, NaN)];
    });
    const inside = corners.every((c) => c.every((value) => value >= -CORNER_SLACK && value <= 1 + CORNER_SLACK));
    if (inside) frontPhoto = { photo: photoIndex(fp.photo), corners: corners.map((c) => c.map((value) => clamp(value, 0, 1))) };
    else notes.push('frontPhoto: a corner lies outside the photo, the photo is not used');
  }

  const parsed = blueprintSchema.safeParse({
    schemaVersion: BLUEPRINT_SCHEMA_VERSION,
    summary: text(draft.summary, BLUEPRINT_LIMITS.text),
    shapeClass: draft.shapeClass,
    materials,
    boxes,
    cylinders,
    fronts,
    frontPhoto,
    uncertain: arrayOf(draft.uncertain)
      .map((item) => text(item, BLUEPRINT_LIMITS.text))
      .filter((item) => item.length > 0)
      .slice(0, BLUEPRINT_LIMITS.uncertain),
  });
  if (!parsed.success) {
    for (const issue of parsed.error.issues.slice(0, 12)) notes.push(`${issue.path.join('.')}: ${issue.message}`);
    return { blueprint: null, notes };
  }
  return { blueprint: parsed.data, notes };
}
