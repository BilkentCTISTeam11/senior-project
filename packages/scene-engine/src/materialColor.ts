/**
 * LV-8 ADR-1 stage 1a (capability `material-color-v1`): pure helpers of the free-colour `MaterialRef.colorHex`.
 */
import { designZoneFinish, type ColorHex, type SceneDocument } from '@keyif/scene-schema';

/**
 * Normalises a user-typed colour to the schema's strict `#rrggbb` (lowercase). Accepts `#RGB`, `RGB`, `#RRGGBB`, `RRGGBB`,
 * any case, surrounding whitespace; rejects alpha, names, other lengths and anything else (null). The schema stays strict:
 * clients normalise before save and the API never repairs.
 */
export function normalizeColorHex(input: string): ColorHex | null {
  const match = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(input.trim());
  if (!match) return null;
  const digits = match[1]!.toLowerCase();
  const full = digits.length === 3 ? [...digits].map((c) => c + c).join('') : digits;
  return `#${full}` as ColorHex;
}

type ColorScene = Pick<SceneDocument, 'floor' | 'defaultWall' | 'walls' | 'ceiling' | 'structureFinishes'> & Partial<Pick<SceneDocument, 'designZones'>>;

/**
 * Every colour slot of a scene by key; only slots that hold a `colorHex` appear. Walls are keyed by `wallIndex` (scene walls carry
 * no id), so with the flag off, deleting a wall can shift later keys and read as a changed colour (a spurious 422 until the flag is on).
 */
function colorSlots(scene: ColorScene): Map<string, string> {
  const slots = new Map<string, string>();
  const put = (key: string, value: { colorHex?: string } | undefined): void => {
    if (value?.colorHex !== undefined) slots.set(key, value.colorHex);
  };
  put('floor', scene.floor);
  put('defaultWall', scene.defaultWall);
  put('ceiling', scene.ceiling);
  for (const wall of scene.walls ?? []) put(`wall:${wall.wallIndex}`, wall.material);
  for (const finish of scene.structureFinishes ?? []) put(`structure:${finish.structureId}`, finish.material);
  // LV-8 ADR-1 §4.3: every design zone's finish is a colour slot too (keyed by zone id).
  for (const zone of scene.designZones ?? []) put(`zone:${zone.id}`, designZoneFinish(zone));
  return slots;
}

/**
 * The feature-flag change test of `material-color-v1` (like `changedSkirting`): true when `after` holds a `colorHex` in a slot
 * where `before` had none or a different one. Unchanged stored colours and every removal edit never count, so a design with a
 * stored colour stays saveable and cleanable while the flag is off.
 */
export function changedMaterialColor(before: ColorScene, after: ColorScene): boolean {
  const was = colorSlots(before);
  for (const [key, hex] of colorSlots(after)) if (was.get(key) !== hex) return true;
  return false;
}
