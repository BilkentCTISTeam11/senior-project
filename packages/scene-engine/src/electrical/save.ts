import { ELECTRICAL_LIMITS, LightRefSchema, isEmptyElectrical, jsonByteLength, type Electrical, type SceneDocument } from '@keyif/scene-schema';

/** PRO-V2-12 §3 and §4: what the server checks of `scene.electrical` when a design is saved, and what a copy for somebody else gets of it. */
type Holder = Pick<SceneDocument, 'electrical'>;

export type ElectricalSaveIssue =
  | { code: 'ELECTRICAL_LIMIT'; details: { what: 'points' | 'controls' | 'lights'; count: number; limit: number } }
  | { code: 'ELECTRICAL_TOO_LARGE'; details: { bytes: number; limit: number } }
  | { code: 'ELECTRICAL_DUPLICATE_ID'; details: { what: 'points' | 'controls'; id: string } };

const countsOf = ({ points, controls, notLights = [] }: Electrical) =>
  ({ points: points.length, controls: controls.length, lights: controls.reduce((sum, c) => sum + c.lights.length, notLights.length) });

/**
 * The first limit a save is over, or null. A design that was over a number already (the limit was higher when it was stored) is refused only
 * when it has more than before, so an ordinary save and taking points away always pass. Links that lead nowhere and points without a wall are
 * no reason to refuse a save.
 */
export function electricalSaveIssue(stored: Holder, { electrical }: Holder): ElectricalSaveIssue | null {
  if (!electrical) return null;
  const { points, controls } = electrical;
  const counts = countsOf(electrical);
  const before = stored.electrical && countsOf(stored.electrical);
  for (const what of ['points', 'controls', 'lights'] as const)
    if (counts[what] > Math.max(ELECTRICAL_LIMITS[what], before?.[what] ?? 0)) return { code: 'ELECTRICAL_LIMIT', details: { what, count: counts[what], limit: ELECTRICAL_LIMITS[what] } };
  const bytes = jsonByteLength(electrical);
  if (bytes > ELECTRICAL_LIMITS.bytes && !(stored.electrical && bytes <= jsonByteLength(stored.electrical))) return { code: 'ELECTRICAL_TOO_LARGE', details: { bytes, limit: ELECTRICAL_LIMITS.bytes } };
  for (const [what, list] of [['points', points], ['controls', controls]] as const) {
    const seen = new Set<string>();
    for (const { id } of list) {
      if (seen.has(id)) return { code: 'ELECTRICAL_DUPLICATE_ID', details: { what, id } };
      seen.add(id);
    }
  }
  return null;
}

/**
 * Whether the scene holds something that the stored one does not: a point that is new or not exactly as stored, a control with a new id, a
 * switch, light or `outside` its control did not have, or a new `notLights` entry. Taking anything away is no change here, so a design can be
 * cleaned up while the feature is off. Both scenes have been through the schema, which puts the keys of a point in one order.
 */
export function changedElectrical(stored: Holder, scene: Holder): boolean {
  if (!scene.electrical) return false;
  const { points, controls, notLights = [] } = scene.electrical;
  const was = { points: new Set(stored.electrical?.points.map((p) => JSON.stringify(p))), controls: new Map(stored.electrical?.controls.map((c) => [c.id, c])) };
  const among = (list: readonly string[], known: readonly string[] | undefined): boolean => {
    const entries = new Set(known);
    return list.every((entry) => entries.has(entry));
  };
  return (
    points.some((p) => !was.points.has(JSON.stringify(p))) ||
    controls.some((c) => {
      const before = was.controls.get(c.id);
      return !before || (c.outside === true && before.outside !== true) || !among(c.switches, before.switches) || !among(c.lights, before.lights);
    }) ||
    !among(notLights, stored.electrical?.notLights)
  );
}

/** The scene without an `electrical` field in which nothing is left. */
export function withoutEmptyElectrical(scene: SceneDocument): SceneDocument {
  if (!scene.electrical || !isEmptyElectrical(scene.electrical)) return scene;
  const { electrical: _empty, ...rest } = scene;
  return rest;
}

/**
 * The points and links of a design that is copied into another account. The copy has no scanned objects, so a scanned light (`cap:`) becomes the
 * product that replaced it, when that is in the scene, and is taken out otherwise. The scene itself when it has no such reference.
 */
export function electricalForCopy(scene: SceneDocument): SceneDocument {
  const { electrical } = scene;
  const scanned = (ref: string): boolean => ref.startsWith('cap:');
  if (!electrical || ![...electrical.controls.flatMap((c) => c.lights), ...(electrical.notLights ?? [])].some(scanned)) return scene;
  const items = new Set(scene.items.map((item) => item.id));
  const replaced = new Map<string, string>();
  for (const { capturedId, replacedByItemId: id } of scene.capturedEdits ?? [])
    // An id the schema of a reference has no room for is left out, or the copy could not be read.
    if (id && items.has(id) && LightRefSchema.safeParse(`item:${id}`).success) replaced.set(`cap:${capturedId}`, `item:${id}`);
  const refs = (list: readonly string[]): string[] => [...new Set(list.flatMap((ref) => (scanned(ref) ? (replaced.get(ref) ?? []) : ref)))];
  const next: Electrical = { ...electrical, controls: electrical.controls.map((c) => ({ ...c, lights: refs(c.lights) })) };
  if (electrical.notLights) next.notLights = refs(electrical.notLights);
  return withoutEmptyElectrical({ ...scene, electrical: next });
}
