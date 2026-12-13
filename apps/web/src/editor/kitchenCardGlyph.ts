/**
 * CV3-05a5c (spec §4.3) — the front-elevation glyph of a module card as a pure model: the width / height ratio, the door,
 * drawer and shelf counts the template declares, and the appliance marks (sink, oven, dishwasher, fridge). A template
 * without those keys falls back to a plain box. `KitchenModuleGlyph` draws it; tests read the structure, not markup.
 */
import type { ConfigModuleType } from '@keyif/scene-schema';

export type GlyphMark = 'sink' | 'oven' | 'dishwasher' | 'fridge' | 'glass' | 'corner' | 'blind';
export type GlyphBody = 'doors' | 'open' | 'panel';

export interface GlyphModel {
  /** Drawing box in viewBox units: the height is fixed, the width follows the module's ratio (clamped so a filler stays visible). */
  w: number;
  h: number;
  /** Real width / height of the module. */
  aspect: number;
  body: GlyphBody;
  doors: number;
  drawers: number;
  shelves: number;
  marks: GlyphMark[];
}

export const GLYPH_H = 100;
const MIN_W = 14;
const MAX_W = 150;

type Options = Readonly<Record<string, string | number | boolean>>;
const count = (options: Options, key: string): number | undefined => {
  const v = options[key];
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= 12 ? v : undefined;
};

/** The options a template declares, at their defaults (the card shows the module as it would be inserted). */
export function defaultOptions(declared: Readonly<Record<string, { default?: string | number | boolean; values?: readonly (string | number | boolean)[]; min?: number }>>): Options {
  const out: Record<string, string | number | boolean> = {};
  for (const [key, d] of Object.entries(declared)) {
    const value = d.default ?? d.values?.[0] ?? d.min;
    if (value !== undefined) out[key] = value;
  }
  return out;
}

export function glyphModelOf(
  moduleType: ConfigModuleType,
  widthM: number,
  heightM: number,
  options: Options,
  slotKinds: readonly string[] = [],
): GlyphModel {
  const aspect = heightM > 0 && widthM > 0 ? widthM / heightM : 0.7;
  const w = Math.min(MAX_W, Math.max(MIN_W, Math.round(GLYPH_H * aspect)));
  const marks: GlyphMark[] = [];
  const shelves = count(options, 'shelves') ?? 0;
  if (moduleType === 'FILLER' || moduleType === 'END_PANEL' || moduleType === 'STORAGE_FILLER' || moduleType === 'STORAGE_END_PANEL' || options.panelOnly === true)
    return { w, h: GLYPH_H, aspect, body: 'panel', doors: 0, drawers: 0, shelves: 0, marks };
  if (options.glass === true) marks.push('glass');
  if (moduleType === 'BASE_SINK') marks.push('sink');
  if (moduleType === 'BASE_CORNER_L' || moduleType === 'WALL_CORNER') marks.push('corner');
  if (moduleType === 'BASE_CORNER_BLIND') marks.push('blind');
  if (slotKinds.some((k) => k.startsWith('OVEN'))) marks.push('oven');
  if (slotKinds.includes('DISHWASHER')) marks.push('dishwasher');
  if (slotKinds.includes('FRIDGE_INT')) marks.push('fridge');
  const declaredDoors = count(options, 'doors');
  let drawers = count(options, 'drawers') ?? 0;
  let doors: number;
  if (declaredDoors !== undefined) doors = declaredDoors;
  else if (moduleType === 'BASE_DRAWER' || marks.includes('oven')) doors = 0;
  else if (marks.includes('dishwasher') || marks.includes('fridge') || marks.includes('corner')) doors = 1;
  else doors = widthM >= 0.75 ? 2 : 1;
  // A drawer-only module without a count still has fronts.
  if (moduleType === 'BASE_DRAWER' && drawers === 0) drawers = 3;
  const body: GlyphBody = doors === 0 && drawers === 0 && shelves > 0 ? 'open' : 'doors';
  return { w, h: GLYPH_H, aspect, body, doors, drawers, shelves, marks };
}
