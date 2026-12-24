import type { SceneDocument } from '@keyif/scene-schema';

/** GENEL-15: the scene and name of the last load or save, as the editor held them then. */
export interface SavedContent {
  scene: SceneDocument;
  name: string;
}

/** Equal JSON content; key order and `undefined` keys do not count. Equal references end it at once, so shared parts cost nothing. */
export function sameContent(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null || Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a) && a.length !== (b as unknown[]).length) return false;
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  return [...new Set([...Object.keys(left), ...Object.keys(right)])].every((key) => sameContent(left[key], right[key]));
}

/** Whether this scene and name still have to be saved. An unknown saved content (`null`) always has to. For a user's step, not for a pointer move. */
export const differsFromSaved = (saved: SavedContent | null, scene: SceneDocument | null, name: string): boolean =>
  !saved || saved.name !== name || !sameContent(saved.scene, scene);
