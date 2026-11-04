/**
 * CV3-01a Part D — scene capabilities. A key names a scene feature an older client cannot round-trip: it would drop
 * the fields on its next save. Clients declare what they support in the `X-Scene-Capabilities` request header
 * (absent = none); the API refuses a design write with 409 `SCENE_CAPABILITY_REQUIRED` when the stored or the
 * submitted scene needs a key the client did not declare. CV2-04 and CV2-10 add their keys here.
 */
import type { SceneDocument } from './index';

export const SCENE_CAPABILITIES = ['custom-furniture-v1', 'custom-furniture-v2'] as const;
export type SceneCapability = (typeof SCENE_CAPABILITIES)[number];

/** Request header carrying the client's comma-separated capability keys. */
export const SCENE_CAPABILITIES_HEADER = 'X-Scene-Capabilities';

/**
 * The capabilities a scene needs to be saved without loss. CV3-03 (ADR-03-1): `custom-furniture-v1` means "round-trips the
 * CV3 scene fields as of 03" (runs in the frame-independent shape, `runOffset`); any later CV3 field gets a new key.
 * CV3-04 (ADR-04-1): `custom-furniture-v2` adds `KitchenRun.worktop`; a scene with a run that has one needs both keys.
 */
export function requiredSceneCapabilities(scene: Pick<SceneDocument, 'items' | 'kitchenRuns'>): SceneCapability[] {
  const custom =
    (scene.kitchenRuns?.length ?? 0) > 0 ||
    scene.items.some(
      (item) => item.config !== undefined || item.runId !== undefined || item.slot !== undefined || item.runOffset !== undefined,
    );
  if (!custom) return [];
  return scene.kitchenRuns?.some((run) => run.worktop !== undefined) ? ['custom-furniture-v1', 'custom-furniture-v2'] : ['custom-furniture-v1'];
}

/** The keys of an `X-Scene-Capabilities` header value; absent or empty is none, unknown keys are kept (and ignored). */
export function parseSceneCapabilities(header: string | string[] | undefined): Set<string> {
  const value = Array.isArray(header) ? header.join(',') : (header ?? '');
  return new Set(value.split(',').map((key) => key.trim()).filter(Boolean));
}
