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
  FILL_KINDS,
  FILL_PATTERNS,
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
const facing = (description: string): Json =>
  object(
    { x: integer('Towards the right.'), y: integer('Upwards.'), z: integer('Towards the front.') },
    `${description} Only the direction counts, not the length: {"x":0,"y":0,"z":1} faces the front (stands upright like a wall mirror), {"x":0,"y":1,"z":0} faces up (lies flat like a table top), {"x":0,"y":707,"z":707} faces up and to the front (tilted back 45 degrees, like the seat of a hoop chair).`,
  );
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
  rings: list(
    object({
      id: string('Short lowercase id.'),
      role,
      centre: point('The centre of the circle.'),
      normal: facing('The direction the ring faces: square to the plane of the circle.'),
      radius: integer('Radius of the circle through the middle of the tube, in mm: half the outer diameter minus the tube radius.'),
      tube: integer('Radius of the tube or bar the ring is bent from, in mm.'),
      ellipse: number('For an oval ring: its half extent along its top divided by radius (its half extent along its right), between 0.2 and 1; 1 for a round ring. An oval hoop wider than it is deep is e.g. 0.8.'),
      arcStart: integer('Where the ring starts, in degrees round the circle: 0 is its right, 90 its top (for a ring lying flat, 90 is towards the back). 0 for a whole ring.'),
      arcEnd: integer('Where it ends, in degrees, counting on from arcStart through 90: 360 for a whole ring, 180 for the upper half.'),
      material,
      mirror,
      repeat,
    }),
    'Round parts bent from a tube or bar: the hoop of a hoop or papasan chair, the frame of a round mirror, the rim of a round table, a round foot ring. At most 24.',
  ),
  panels: list(
    object({
      id: string('Short lowercase id.'),
      role,
      ring: nullable(string('The id of a ring whose inside this panel fills; it then takes that ring\'s position, direction and size, and centre, normal, halfWidth and halfHeight are not used. Null for a panel of its own.')),
      centre: point('The centre of the panel.'),
      normal: facing('The direction the panel faces.'),
      halfWidth: integer('Half the panel\'s width along its own right, in mm (the radius of a round panel).'),
      halfHeight: integer('Half its extent along its own top, in mm (towards the back for a panel lying flat); equal to halfWidth for a round panel.'),
      thickness: integer('Thickness of a solid panel in mm.'),
      fill: object(
        {
          kind: oneOf(FILL_KINDS, 'solid: a flat slab (a round top, a mirror disc, a seat board). cords: separate cords or strings you can see through. woven: a see-through lattice of cords crossing at right angles (cane, rattan, a string mesh).'),
          layout: oneOf(FILL_PATTERNS, 'For cords: parallel cords side by side, or radial cords from the centre out like the spokes of a wheel. Ignored by solid and woven.'),
          count: integer('How many cords: across the panel for parallel, round it for radial, in each direction for woven. At most 64.'),
          cordRadius: integer('Radius of one cord in mm, e.g. 2 for string, 4 for rattan.'),
          angle: integer('Direction of the cords in degrees in the panel\'s plane: 0 runs along its right, 90 along its top. For radial, where the first spoke points.'),
          hub: integer('For radial cords: how far below the centre the spokes meet, in mm along the panel\'s top direction; 0 at the centre. The fan of a string chair often meets low in the seat, under the cushion. 0 for other fills.'),
          sag: integer('For cords and woven: how deep the cords hang below the panel\'s plane at its centre, in mm, measured against the direction the panel faces. Radial cords then form a cone down to the hub, parallel and woven cords a bowl. 0 for cords drawn tight and flat; a string chair whose seat is a deep bowl (a V from the side) sags 200-300. 0 for solid.'),
          hubRadius: integer('For radial cords: the radius in mm of a small round hub where the spokes meet, as at the bottom of a string chair\'s bowl; the spokes then end on its rim and the hub is built in the cords\' material. 0 when the spokes meet in a point, and for other fills.'),
          dome: integer('For solid: how far each face of the slab bulges out at its centre, in mm, for a plump round cushion (0 at its rim); 0 for a flat slab, and for cords and woven.'),
          hubOpen: boolean('For radial cords with a hub: true when the hub is an open ring with nothing inside it, so you can see through its centre (as the small hub at the bottom of a string chair\'s bowl seen from above); false for a closed hub, a ring round a thin disc. false for other fills.'),
        },
        'What fills the panel.',
      ),
      restsOn: nullable(string('For a solid panel that lies on a panel of cords (a cushion in the bowl of a string chair): the id of that cords panel. The program then lays this panel, and the ring it fills, on the cords as they hang: it turns it flat onto the cords under its rim and moves it along the cords panel\'s normal until it rests on them, so you need not work out its height or its tilt; its place across the seat stays as you give it. Null otherwise.')),
      material,
      mirror,
      repeat,
    }),
    'Flat round or oval panels: a seat or back of cords or weave, a cane panel, a round table top, a round mirror. At most 16.',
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

  /** A direction of whole numbers; a zero one is replaced by straight up, with a note. */
  const direction = (value: unknown, label: string): [number, number, number] => {
    const d = isObject(value) ? value : {};
    const out: [number, number, number] = [num(d.x), num(d.y), num(d.z)];
    if (Math.hypot(...out) > 0) return out;
    notes.push(`${label}: the normal is zero, it faces up`);
    return [0, 1, 0];
  };
  const ringIds = new Set<string>();
  const rings = cut(
    arrayOf(draft.rings)
      .filter(isObject)
      .map((r, i) => {
        const id = partId(r.id, `ring_${i}`);
        const radius = metres(r.radius);
        const tube = metres(r.tube);
        if (!(radius >= BLUEPRINT_LIMITS.minSize) || !(tube >= BLUEPRINT_LIMITS.minSize / 2)) {
          notes.push(`ring ${id}: a ring without radius or tube is left out`);
          return null;
        }
        if (tube >= radius) notes.push(`ring ${id}: the tube is as thick as the ring is wide, it is made thinner`);
        return {
          id,
          role: r.role,
          centre: corner(r.centre, 'none', 'none'),
          normal: direction(r.normal, `ring ${id}`),
          radius: clamp(radius, BLUEPRINT_LIMITS.minSize, 2),
          ellipse: num(r.ellipse, 1) > 0 ? clamp(num(r.ellipse, 1), 0.2, 1) : 1,
          tube: clamp(Math.min(tube, radius * 0.95), BLUEPRINT_LIMITS.minSize / 2, 0.2),
          arcStart: clamp(num(r.arcStart), -360, 360),
          arcEnd: clamp(num(r.arcEnd, 360), -360, 720),
          material: materialRef(r.material),
          mirror: r.mirror,
          repeat: repeatOf(r.repeat),
        };
      })
      .filter((r) => r !== null),
    BLUEPRINT_LIMITS.rings,
    'rings',
  );
  for (const ring of rings) ringIds.add(ring.id);

  const panels = cut(
    arrayOf(draft.panels)
      .filter(isObject)
      .map((p, i) => {
        const id = partId(p.id, `panel_${i}`);
        const f = isObject(p.fill) ? p.fill : {};
        const ring = p.ring === null || p.ring === undefined ? null : slug(p.ring, '');
        const known = ring !== null && ringIds.has(ring);
        if (ring !== null && !known) notes.push(`panel ${id}: there is no ring "${text(p.ring, 60)}", its own centre and size are used`);
        const radii: [number, number] = [clamp(metres(p.halfWidth), 0, 2), clamp(metres(p.halfHeight), 0, 2)];
        if (!known && !(radii[0] >= BLUEPRINT_LIMITS.minSize && radii[1] >= BLUEPRINT_LIMITS.minSize)) {
          notes.push(`panel ${id}: a panel without size is left out`);
          return null;
        }
        const kind = (FILL_KINDS as readonly unknown[]).includes(f.kind) ? f.kind : 'solid';
        if (kind !== f.kind) notes.push(`panel ${id}: unknown fill "${text(f.kind, 20)}", it is solid`);
        const count = Math.round(num(f.count, 1));
        if (kind !== 'solid' && count > BLUEPRINT_LIMITS.cords) notes.push(`panel ${id}: ${count} cords, at most ${BLUEPRINT_LIMITS.cords} are used`);
        const thickness = metres(p.thickness);
        if (kind === 'solid' && !(thickness >= BLUEPRINT_LIMITS.minSize)) notes.push(`panel ${id}: a solid panel without thickness is made 10 mm thick`);
        return {
          id,
          role: p.role,
          ring: known ? ring : null,
          centre: corner(p.centre, 'none', 'none'),
          // A panel inside a ring takes the ring's direction: its own is not read, so a zero one is no mistake.
          normal: known ? ([0, 1, 0] as [number, number, number]) : direction(p.normal, `panel ${id}`),
          radii,
          thickness: thickness >= BLUEPRINT_LIMITS.minSize ? clamp(thickness, BLUEPRINT_LIMITS.minSize, 0.2) : 0.01,
          fill: {
            kind,
            pattern: (FILL_PATTERNS as readonly unknown[]).includes(f.layout) ? f.layout : 'parallel',
            count: clamp(count, 1, BLUEPRINT_LIMITS.cords),
            cordRadius: clamp(metres(f.cordRadius, 2), BLUEPRINT_LIMITS.minSize / 2, 0.02),
            angle: clamp(num(f.angle), -360, 360),
            hub: clamp(metres(f.hub), -2, 2),
            sag: kind === 'solid' ? 0 : clamp(metres(f.sag), 0, 1),
            hubRadius: kind === 'cords' && f.layout === 'radial' ? clamp(metres(f.hubRadius), 0, 0.2) : 0,
            dome: kind === 'solid' ? clamp(metres(f.dome), 0, 0.2) : 0,
            // Only an open hub is written: a blueprint without one builds exactly as before the option existed.
            ...(kind === 'cords' && f.layout === 'radial' && f.hubOpen === true ? { hubOpen: true } : {}),
          },
          // Checked against the other panels' ids below, once they are all read.
          ...(typeof p.restsOn === 'string' && p.restsOn.trim() !== '' ? { restsOn: slug(p.restsOn, '') } : {}),
          material: materialRef(p.material),
          mirror: p.mirror,
          repeat: repeatOf(p.repeat),
        };
      })
      .filter((p) => p !== null),
    BLUEPRINT_LIMITS.panels,
    'panels',
  );
  // A panel rests only on another panel of cords that is there, and only a solid one rests: otherwise it stays as given.
  for (const panel of panels) {
    if (!('restsOn' in panel)) continue;
    const target = panels.find((other) => other.id === panel.restsOn && other !== panel);
    if (panel.fill.kind !== 'solid' || !target || target.fill.kind === 'solid') {
      notes.push(`panel ${panel.id}: restsOn "${panel.restsOn}" is not another panel of cords under a solid panel, it stays where it is given`);
      delete (panel as { restsOn?: string }).restsOn;
    }
  }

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
    rings,
    panels,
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
