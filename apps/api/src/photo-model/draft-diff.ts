/**
 * OC-10a part 1a: the diff of two drafts by layer, and the draft an answer carries, moved as they are from the OC-01c
 * experiment (`apps/api/test/live/capture/experiment.ts`). Pure: no files, no network. The job uses the diff for
 * `CHANGED_OUTSIDE_LAYER` (spec D5, D6); the spike's experiment mode reads it from here.
 */

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
const arrayOf = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const BLUEPRINT_LISTS = ['materials', 'boxes', 'cylinders', 'fronts', 'rings', 'panels'] as const;

/** Which kind of answer a draft is read from: a review carries it in `revised`, the others are the blueprint itself. */
export type DraftAnswerArm = 'review' | 'detail' | 'cheap';

/**
 * The draft that a builder's answer carries, or null when it carries none. A review carries it in `revised`; the
 * other arms answer with the blueprint itself. A blueprint that came wrapped in a review object all the same is
 * unwrapped, so that a slip in the answer's form does not cost the paid answer. Whether the draft is a usable
 * blueprint is decided by building it.
 */
export function armDraftOf(arm: DraftAnswerArm, json: unknown): Json | null {
  if (!isObject(json)) return null;
  if (arm === 'review') return isObject(json.revised) ? json.revised : null;
  if (!BLUEPRINT_LISTS.some((name) => Array.isArray(json[name])) && isObject(json.revised)) return json.revised;
  return json;
}

// The diff of two drafts, by layer.

export const DRAFT_LAYERS = ['structure', 'detail', 'materials', 'other'] as const;
export type DraftLayer = (typeof DRAFT_LAYERS)[number];

/**
 * The field table of OC-01c section C item 3, as paths into the draft with `[]` for "every entry of this list". An
 * entry covers everything below it. `frame`, `recesses` and `handle` of a fronts entry are detail as a whole, the
 * material they name included: that reference travels with the object (item 5). `summary` and `uncertain` belong to
 * no layer: they come from the first step. A unit test walks the draft schema and fails when a property is covered by
 * no entry or by two.
 */
export const DRAFT_FIELD_LAYERS: Readonly<Record<string, DraftLayer>> = {
  summary: 'other',
  uncertain: 'other',
  shapeClass: 'structure',
  materials: 'materials',
  frontPhoto: 'materials',
  'boxes[].id': 'structure',
  'boxes[].role': 'structure',
  'boxes[].min': 'structure',
  'boxes[].max': 'structure',
  'boxes[].mirror': 'structure',
  'boxes[].repeat': 'structure',
  'boxes[].bevel': 'detail',
  'boxes[].material': 'materials',
  'boxes[].photo': 'materials',
  'cylinders[].id': 'structure',
  'cylinders[].role': 'structure',
  'cylinders[].from': 'structure',
  'cylinders[].to': 'structure',
  'cylinders[].mirror': 'structure',
  'cylinders[].repeat': 'structure',
  'cylinders[].section': 'detail',
  'cylinders[].radiusFrom': 'detail',
  'cylinders[].radiusTo': 'detail',
  'cylinders[].material': 'materials',
  'fronts[].id': 'structure',
  'fronts[].x': 'structure',
  'fronts[].y': 'structure',
  'fronts[].zFront': 'structure',
  'fronts[].thickness': 'structure',
  'fronts[].columns': 'structure',
  'fronts[].rows': 'structure',
  'fronts[].gap': 'structure',
  'fronts[].kind': 'structure',
  'fronts[].material': 'materials',
  'fronts[].photo': 'materials',
  'fronts[].handle': 'detail',
  'fronts[].frame': 'detail',
  'fronts[].recesses': 'detail',
  'fronts[].cells[].column': 'structure',
  'fronts[].cells[].row': 'structure',
  'fronts[].cells[].kind': 'structure',
  'fronts[].cells[].material': 'materials',
  'fronts[].cells[].handleSide': 'detail',
  // OC-11: where a ring or a panel is and how big is structure (a panel's thickness too); the tube and the fill are detail.
  'rings[].id': 'structure',
  'rings[].role': 'structure',
  'rings[].centre': 'structure',
  'rings[].normal': 'structure',
  'rings[].radius': 'structure',
  'rings[].ellipse': 'structure',
  'rings[].arcStart': 'structure',
  'rings[].arcEnd': 'structure',
  'rings[].mirror': 'structure',
  'rings[].repeat': 'structure',
  'rings[].tube': 'detail',
  'rings[].material': 'materials',
  'panels[].id': 'structure',
  'panels[].role': 'structure',
  'panels[].ring': 'structure',
  'panels[].centre': 'structure',
  'panels[].normal': 'structure',
  'panels[].halfWidth': 'structure',
  'panels[].halfHeight': 'structure',
  'panels[].mirror': 'structure',
  'panels[].repeat': 'structure',
  'panels[].thickness': 'structure',
  'panels[].fill': 'detail',
  // Which panel a cushion rests on decides where it is: structure, as its centre is.
  'panels[].restsOn': 'structure',
  'panels[].material': 'materials',
};

const covers = (entry: string, field: string) => field === entry || field.startsWith(`${entry}.`) || field.startsWith(`${entry}[]`);

/** The layer of a field given as a path with `[]` for list entries; null for a field the table does not know. */
export function fieldLayer(field: string): DraftLayer | null {
  for (const [entry, layer] of Object.entries(DRAFT_FIELD_LAYERS)) if (covers(entry, field)) return layer;
  return null;
}

export interface DraftDifference {
  /** Where the drafts differ: `fronts[doors].handle.length`, `fronts[doors].cells[1,0].handleSide`, `boxes[grip]`. */
  path: string;
  layer: DraftLayer;
  /** `added` and `removed`: present on one side only (a part, a frame, a recess, a cell's setting). */
  change: 'changed' | 'added' | 'removed';
}

/** Two lengths in millimetres that differ by less than this are the same length. */
const SAME_MM = 1;
/** Positions in a photo are 0..1, so they get a tolerance of their own: a thousandth of the picture. */
const SAME_FRACTION = 0.001;
const PHOTO_FRACTION = /^(materials\[\]\.(sample\.(x|y)|swatch\.(left|top|right|bottom))|frontPhoto\.[A-Za-z]+\.(x|y))$/;

const sameLeaf = (before: unknown, after: unknown, field: string): boolean => {
  if (typeof before === 'number' && typeof after === 'number') return Math.abs(before - after) < (PHOTO_FRACTION.test(field) ? SAME_FRACTION : SAME_MM);
  return before === after;
};
const absent = (value: unknown) => value === null || value === undefined;
const nested = (value: unknown) => typeof value === 'object' && value !== null;

/**
 * Every leaf in which two drafts differ, with the layer it belongs to. The drafts are the millimetre JSON a model
 * writes (`BLUEPRINT_DRAFT_SCHEMA`), compared as written: ids are not cleaned and nothing is clamped.
 *
 * - Materials, boxes, cylinders and fronts are matched by `id`; a part on one side only is one entry at the part's
 *   path. An added or removed box or cylinder with role `handle` is detail, any other part structure, a material
 *   materials.
 * - Cells are matched by column and row. A cell on one side only is compared with the cell the other side implies
 *   (the entry's kind, no material, no handle side), so adding a cell only to give a door its handle side is detail.
 * - Recesses have no id: those equal on both sides are paired first, the rest in order.
 * - `columns` and `rows` are relative weights, compared as shares of the entry's extent, one entry per list.
 * - Lengths that differ by less than 1 mm are equal; a position in a photo by less than 0.001.
 */
export function draftDiff(before: unknown, after: unknown): DraftDifference[] {
  const out: DraftDifference[] = [];
  const b = isObject(before) ? before : {};
  const a = isObject(after) ? after : {};
  const push = (path: string, field: string, change: DraftDifference['change'], layer?: DraftLayer) => {
    out.push({ path, layer: layer ?? fieldLayer(field) ?? 'other', change });
  };

  /** Any two values: objects key by key, lists entry by entry, and one entry where one side has no such thing. */
  const walk = (x: unknown, y: unknown, path: string, field: string, into = push): void => {
    if (isObject(x) && isObject(y)) {
      for (const key of new Set([...Object.keys(x), ...Object.keys(y)])) walk(x[key], y[key], `${path}.${key}`, `${field}.${key}`, into);
    } else if (Array.isArray(x) && Array.isArray(y)) {
      if (x.length !== y.length) into(path, field, 'changed');
      else x.forEach((item, i) => walk(item, y[i], `${path}[${i}]`, `${field}[]`, into));
    } else if (nested(x) || nested(y)) {
      into(path, field, absent(x) ? 'added' : absent(y) ? 'removed' : 'changed');
    } else if (!sameLeaf(x, y, field) && !(absent(x) && absent(y))) {
      into(path, field, absent(x) ? 'added' : absent(y) ? 'removed' : 'changed');
    }
  };
  const equal = (x: unknown, y: unknown, field: string): boolean => {
    let differs = false;
    walk(x, y, '', field, () => { differs = true; });
    return !differs;
  };

  const span = (entry: Json, axis: 'x' | 'y'): number | null => {
    const range = entry[axis];
    if (!isObject(range) || typeof range.min !== 'number' || typeof range.max !== 'number') return null;
    const length = Math.abs(range.max - range.min);
    return length > 0 ? length : null;
  };
  /** Relative weights as shares of one extent in millimetres. */
  const weights = (x: unknown, y: unknown, path: string, field: string, extent: number): void => {
    const numbers = (list: unknown[]) => list.every((item) => typeof item === 'number' && Number.isFinite(item) && item > 0);
    if (!Array.isArray(x) || !Array.isArray(y) || !numbers(x) || !numbers(y)) return walk(x, y, path, field);
    const shares = (list: number[]) => list.map((item) => (item / list.reduce((sum, value) => sum + value, 0)) * extent);
    const [sx, sy] = [shares(x as number[]), shares(y as number[])];
    if (sx.length !== sy.length || sx.some((share, i) => Math.abs(share - sy[i]!) >= SAME_MM)) push(path, field, 'changed');
  };

  const recesses = (x: unknown, y: unknown, path: string): void => {
    const field = 'fronts[].recesses';
    if (!Array.isArray(x) || !Array.isArray(y)) return walk(x, y, path, field);
    const rest = y.map((item: unknown, index) => ({ item, index }));
    const unpaired: { item: unknown; index: number }[] = [];
    x.forEach((item: unknown, index) => {
      const hit = rest.findIndex((candidate) => equal(item, candidate.item, `${field}[]`));
      if (hit >= 0) rest.splice(hit, 1);
      else unpaired.push({ item, index });
    });
    for (let i = 0; i < Math.max(unpaired.length, rest.length); i++) {
      const [from, to] = [unpaired[i], rest[i]];
      if (from && to) walk(from.item, to.item, `${path}[${to.index}]`, `${field}[]`);
      else if (to) push(`${path}[${to.index}]`, `${field}[]`, 'added');
      else if (from) push(`${path}[${from.index}]`, `${field}[]`, 'removed');
    }
  };

  const cells = (x: Json, y: Json, path: string): void => {
    const field = 'fronts[].cells';
    if (!Array.isArray(x.cells ?? []) || !Array.isArray(y.cells ?? [])) return walk(x.cells, y.cells, path, field);
    const byPlace = (entry: Json) => new Map(arrayOf(entry.cells).filter(isObject).map((cell) => [`${String(cell.column)},${String(cell.row)}`, cell] as const));
    const [from, to] = [byPlace(x), byPlace(y)];
    for (const place of new Set([...from.keys(), ...to.keys()])) {
      const [was, is] = [from.get(place), to.get(place)];
      // The cell that a side without one implies: the entry's own kind, its material and its handle side.
      const implied = (entry: Json): Json => ({ kind: entry.kind, material: null, handleSide: null });
      const change = was && is ? 'changed' : is ? 'added' : 'removed';
      const [left, right] = [was ?? implied(x), is ?? implied(y)];
      for (const key of new Set([...Object.keys(left), ...Object.keys(right)])) {
        if (key === 'column' || key === 'row') continue;
        // A cell on both sides keeps each leaf's own word (a material that was null is added); a cell on one side
        // only is added or removed as a whole.
        walk(left[key] ?? null, right[key] ?? null, `${path}[${place}].${key}`, `${field}[].${key}`, (at, name, leaf) => push(at, name, was && is ? leaf : change));
      }
    }
  };

  /** The entries of a list by id; an entry without one, or with one used before, gets a key of its own. */
  const byId = (list: unknown): Map<string, Json> => {
    const map = new Map<string, Json>();
    arrayOf(list).forEach((item, index) => {
      const base = isObject(item) && typeof item.id === 'string' && item.id !== '' ? item.id : `#${index}`;
      let key = base;
      for (let n = 2; map.has(key); n++) key = `${base}#${n}`;
      map.set(key, isObject(item) ? item : {});
    });
    return map;
  };
  const partLayer = (list: string, part: Json): DraftLayer => (list === 'materials' ? 'materials' : list !== 'fronts' && part.role === 'handle' ? 'detail' : 'structure');
  const parts = (list: (typeof BLUEPRINT_LISTS)[number]): void => {
    if (!Array.isArray(b[list] ?? []) || !Array.isArray(a[list] ?? [])) return walk(b[list], a[list], list, list);
    const [from, to] = [byId(b[list]), byId(a[list])];
    for (const id of new Set([...from.keys(), ...to.keys()])) {
      const [was, is] = [from.get(id), to.get(id)];
      const path = `${list}[${id}]`;
      if (!was || !is) {
        push(path, `${list}[]`, is ? 'added' : 'removed', partLayer(list, (is ?? was)!));
        continue;
      }
      for (const key of new Set([...Object.keys(was), ...Object.keys(is)])) {
        const [at, field] = [`${path}.${key}`, `${list}[].${key}`];
        if (list === 'fronts' && key === 'columns') weights(was.columns, is.columns, at, field, span(was, 'x') ?? span(is, 'x') ?? 1000);
        else if (list === 'fronts' && key === 'rows') weights(was.rows, is.rows, at, field, span(was, 'y') ?? span(is, 'y') ?? 1000);
        else if (list === 'fronts' && key === 'recesses') recesses(was.recesses, is.recesses, at);
        else if (list === 'fronts' && key === 'cells') cells(was, is, at);
        else walk(was[key], is[key], at, field);
      }
    }
  };

  const lists: readonly string[] = BLUEPRINT_LISTS;
  for (const key of new Set([...Object.keys(b), ...Object.keys(a)])) {
    if (lists.includes(key)) parts(key as (typeof BLUEPRINT_LISTS)[number]);
    // The questions to the vendor are one field: a reworded list is one difference, not one per question.
    else if (key === 'uncertain') { if (JSON.stringify(b.uncertain ?? null) !== JSON.stringify(a.uncertain ?? null)) push('uncertain', 'uncertain', 'changed'); }
    else walk(b[key], a[key], key, key);
  }
  return out;
}
