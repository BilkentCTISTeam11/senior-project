/**
 * OC-01c step B, spike only: the parts of the experiment mode that need no network and no key, so that they can be
 * tested in the ordinary unit run (`src/ai/capture-spike-experiment.spec.ts`). The experiment takes the first answer
 * of a stored cell through several arms (as stored, an unrestricted review with close looks, a detail-only step, and
 * optionally a cheaper model's own first answer), scores every arm with the second referee and lists, by layer, every
 * field in which an arm's draft differs from the stored one.
 */
import { createHash } from 'node:crypto';
import type { RefereeV2Score } from './prompts';
import { hashInputs, type SourceCell, type Spread } from './rescore';
import type { LedgerEntry } from './spend';

export const EXPERIMENT_ARMS = ['stored', 'review', 'detail', 'cheap'] as const;
export type ExperimentArm = (typeof EXPERIMENT_ARMS)[number];
/** The arms that cost one builder call each. */
export type BuilderArm = Exclude<ExperimentArm, 'stored'>;

/** The arms of one cell, in the order they are reported: `cheap` only when a cheaper model was named. */
export const experimentArms = (cheap: boolean): ExperimentArm[] => EXPERIMENT_ARMS.filter((arm) => arm !== 'cheap' || cheap);

/** The ledger's cell name of one arm of one experiment cell: its spend is counted apart from every other cell's. */
export const experimentCellName = (cell: Pick<SourceCell, 'sourceRun' | 'model'>, arm: ExperimentArm): string => `experiment/${cell.sourceRun}/${cell.model}/${arm}`;

/**
 * A hash of everything that decides what a stored builder answer of an arm means. `looks` and `draft` are null for
 * the `cheap` arm, which sees only the photos. Renders are left out, as in the referee's hash: they are not bit-stable.
 */
export function builderInputsHash(parts: {
  arm: BuilderArm;
  model: string;
  effort: string;
  maxTokens: number;
  task: string;
  looks: string | null;
  draft: string | null;
  surface: string;
  photos: readonly Buffer[];
}): string {
  const { photos, ...rest } = parts;
  return hashInputs(rest, photos);
}

/** A short hash of a text: the system prompt, stored with a run so that answers of another prompt are not continued. */
export const textHash = (value: string): string => createHash('sha256').update(value).digest('hex').slice(0, 16);

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
const arrayOf = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const BLUEPRINT_LISTS = ['materials', 'boxes', 'cylinders', 'fronts', 'rings', 'panels'] as const;

/**
 * The draft that a builder's answer carries, or null when it carries none. A review carries it in `revised`; the
 * other arms answer with the blueprint itself. A blueprint that came wrapped in a review object all the same is
 * unwrapped, so that a slip in the answer's form does not cost the paid answer. Whether the draft is a usable
 * blueprint is decided by building it.
 */
export function armDraftOf(arm: BuilderArm, json: unknown): Json | null {
  if (!isObject(json)) return null;
  if (arm === 'review') return isObject(json.revised) ? json.revised : null;
  if (!BLUEPRINT_LISTS.some((name) => Array.isArray(json[name])) && isObject(json.revised)) return json.revised;
  return json;
}

export interface ArmOutcome {
  /**
   * `stored`: the draft as stored. `built`: the answer's draft was built and is this arm's model. `no-draft`: the
   * answer carried no draft (a review that accepts, a refusal, a cut-off answer). `not-built`: its draft could not be
   * built. `identical`: its draft differs from the stored one in nothing.
   */
  outcome: 'stored' | 'built' | 'no-draft' | 'not-built' | 'identical';
  /** Whether the arm has a model of its own that differs from the stored one. */
  changed: boolean;
  /** The arm whose build is scored for this arm: its own, or `stored` when it changed nothing. Null: nothing to score. */
  scoredBuild: ExperimentArm | null;
}

/**
 * What became of an arm. A review or a detail step that changes nothing usable leaves the stored model standing, so
 * the stored build's scores are the arm's. A cheaper model's failed first answer has no model at all: it is not
 * given the stored model's scores.
 */
export function armOutcome(arm: ExperimentArm, facts: { hasDraft: boolean; built: boolean; differences: number }): ArmOutcome {
  if (arm === 'stored') return { outcome: 'stored', changed: false, scoredBuild: 'stored' };
  const fallback = arm === 'cheap' ? null : 'stored';
  if (!facts.hasDraft) return { outcome: 'no-draft', changed: false, scoredBuild: fallback };
  if (arm !== 'cheap' && facts.differences === 0) return { outcome: 'identical', changed: false, scoredBuild: 'stored' };
  if (!facts.built) return { outcome: 'not-built', changed: false, scoredBuild: fallback };
  return { outcome: 'built', changed: true, scoredBuild: arm };
}

/** What one builder call used and cost, kept beside its answer: a resumed cell reports it without asking again. */
export interface BuilderCall {
  model: string;
  inputTokens: number;
  outputTokens: number;
  thinkingTokens: number | null;
  cacheWriteTokens: number;
  cacheReadTokens: number;
  costUsd: number;
  seconds: number;
  stop: string | null;
  refusal: string | null;
}

export const builderCallOf = (entry: LedgerEntry): BuilderCall => ({
  model: entry.model,
  inputTokens: entry.inputTokens,
  outputTokens: entry.outputTokens,
  thinkingTokens: entry.thinkingTokens,
  cacheWriteTokens: entry.cacheWriteTokens,
  cacheReadTokens: entry.cacheReadTokens,
  costUsd: entry.costMicroUsd / 1e6,
  seconds: Math.round(entry.ms / 1000),
  stop: entry.stop,
  refusal: entry.refusal,
});

/**
 * Why a run cannot be continued with these settings, or null when every one of them is what the run was made with.
 * Only the keys of `wanted` are compared, so a setting that a later version adds does not void an older run by itself.
 */
export function runSettingsMismatch(stored: Readonly<Json>, wanted: Readonly<Json>): string | null {
  const differing = Object.keys(wanted).filter((key) => JSON.stringify(stored[key] ?? null) !== JSON.stringify(wanted[key] ?? null));
  if (differing.length === 0) return null;
  return `was made with ${differing.map((key) => `${key}=${JSON.stringify(stored[key] ?? null)}`).join(', ')} and is now asked for ${differing.map((key) => `${key}=${JSON.stringify(wanted[key] ?? null)}`).join(', ')}`;
}

/** The median of each score minus the stored arm's median: the paired difference inside one cell. Null without both. */
export function medianDeltas(scores: Readonly<Record<RefereeV2Score, Spread>> | null, stored: Readonly<Record<RefereeV2Score, Spread>> | null): Record<RefereeV2Score, number | null> {
  const delta = (name: RefereeV2Score) => {
    const mine = scores?.[name].median ?? null;
    const base = stored?.[name].median ?? null;
    return mine === null || base === null ? null : mine - base;
  };
  return { score: delta('score'), layout: delta('layout'), detail: delta('detail'), materials: delta('materials') };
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

/** How many differences each layer has; every layer is present, also with none. */
export function layerCounts(differences: readonly Pick<DraftDifference, 'layer'>[]): Record<DraftLayer, number> {
  const counts: Record<DraftLayer, number> = { structure: 0, detail: 0, materials: 0, other: 0 };
  for (const difference of differences) counts[difference.layer] += 1;
  return counts;
}

/** The counts as one table cell: `0/7/0/1` for structure, detail, materials, other. */
export const layerCell = (counts: Readonly<Record<DraftLayer, number>> | null): string | null => (counts === null ? null : DRAFT_LAYERS.map((layer) => counts[layer]).join('/'));
