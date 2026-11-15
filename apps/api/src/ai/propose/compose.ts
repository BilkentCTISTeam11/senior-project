import { itemDims, type FixtureDims } from '@keyif/scene-engine';
import { isSkirtingBaseboard, type LightingPreset, type MaterialRef, type SceneDocument } from '@keyif/scene-schema';
import { candidateOf, variantIdOf, type Pick } from './budget';
import { PLAIN_PAINT_WALL_KEYS } from './vocabulary';

export const DEFAULT_BASEBOARD_HEIGHT = 0.1;
export const DEFAULT_CEILING_KEY = 'ceiling/white';
const TONE_KEY = { LIGHT: 'wall/paint-white', MID: 'wall/paint-beige', DARK: 'wall/paint-charcoal' } as const;

export interface ComposeInput {
  /** The solver's scene (items and curtain rails already in it) or, for PICK_ONLY, the working scene. */
  scene: SceneDocument;
  /** Surface and opening picks only matter here; object picks are ignored. */
  picks: readonly Pick[];
  /** A1's baseboard/lighting/palette decisions; null in PLACE_ONLY (no finishes at all). */
  brief: { baseboard: boolean; lighting: LightingPreset; tone: 'LIGHT' | 'MID' | 'DARK' } | null;
  fixtures: ReadonlyMap<string, FixtureDims>;
}

const withVariant = (productId: string, variantId: string | null, key: string): MaterialRef => ({ key, productId, ...(variantId ? { variantId } : {}) });

/** The baseboard key must be a plain-paint wall key: `defaultWall.key` can be a wallpaper or tile and is never copied blindly. */
export function baseboardKey(scene: SceneDocument, tone: 'LIGHT' | 'MID' | 'DARK'): string {
  const existing = scene.baseboard?.key;
  if (existing && PLAIN_PAINT_WALL_KEYS.includes(existing)) return existing;
  return TONE_KEY[tone];
}

export function composeFinishes(input: ComposeInput): SceneDocument {
  if (!input.brief) return input.scene;
  const scene: SceneDocument = structuredClone(input.scene);
  const wallPicks = input.picks.filter((p) => p.slot.surfaceTarget === 'WALL');
  // LV-8 ADR-1: a free colour (`colorHex`) is the user's own choice (as the CV2-25 baseboard guard): never overwritten, and a
  // default-wall repaint keeps the per-wall colours.
  if (wallPicks.some((p) => p.slot.accentWallIndex === undefined)) scene.walls = scene.walls.filter((w) => w.material.colorHex !== undefined);

  for (const pick of input.picks) {
    const c = candidateOf(pick);
    const variantId = variantIdOf(pick);
    const { slot } = pick;
    if (slot.openingId) {
      const old = scene.openings.find((o) => o.openingId === slot.openingId);
      const rest = scene.openings.filter((o) => o.openingId !== slot.openingId);
      const { variantId: _drop, ...keep } = old ?? { openingId: slot.openingId };
      scene.openings = [...rest, { ...keep, openingId: slot.openingId, productId: c.id, ...(variantId ? { variantId } : {}) }];
    } else if (slot.kind === 'SURFACE') {
      if (slot.surfaceTarget === 'FLOOR') {
        if (scene.floor.colorHex === undefined) scene.floor = withVariant(c.id, variantId, scene.floor.key);
      } else if (slot.surfaceTarget === 'CEILING') {
        if (scene.ceiling?.colorHex === undefined) scene.ceiling = withVariant(c.id, variantId, scene.ceiling?.key ?? DEFAULT_CEILING_KEY);
      } else if (slot.accentWallIndex !== undefined) {
        if (scene.walls.some((w) => w.wallIndex === slot.accentWallIndex && w.material.colorHex !== undefined)) continue;
        scene.walls = [...scene.walls.filter((w) => w.wallIndex !== slot.accentWallIndex), { wallIndex: slot.accentWallIndex, material: withVariant(c.id, variantId, scene.defaultWall.key) }];
      } else if (scene.defaultWall.colorHex === undefined) scene.defaultWall = withVariant(c.id, variantId, scene.defaultWall.key);
    }
  }

  // CV2-25 §9 AI guard: a baseboard that holds any skirting-v1 field or a `skirting/*` key is the user's own choice and is left
  // untouched (never auto-change existing items). Legacy baseboards behave exactly as before.
  if (!isSkirtingBaseboard(scene.baseboard)) {
    if (input.brief.baseboard) {
      const key = baseboardKey(scene, input.brief.tone);
      scene.baseboard = { ...(scene.baseboard ?? {}), key, height: scene.baseboard?.height ?? DEFAULT_BASEBOARD_HEIGHT };
    }
    if (scene.baseboard && !PLAIN_PAINT_WALL_KEYS.includes(scene.baseboard.key)) scene.baseboard = { ...scene.baseboard, key: 'wall/paint-white' };
  }

  const fixtureItems = scene.items.filter((i) => (itemDims(i, input.fixtures)?.fixtureType ?? 'NONE') !== 'NONE');
  const first = fixtureItems.find((i) => i.anchor === 'CEILING') ?? fixtureItems[0];
  const keepOld = scene.lighting.fixtureItemId && scene.items.some((i) => i.id === scene.lighting.fixtureItemId) ? scene.lighting.fixtureItemId : null;
  scene.lighting = { ...scene.lighting, preset: input.brief.lighting, fixtureItemId: first?.id ?? keepOld };
  return scene;
}
