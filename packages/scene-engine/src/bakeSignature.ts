import type { RoomDocument, SceneDocument } from '@keyif/scene-schema';
import type { RenderLight } from './renderLights';
import type { RenderDaylightOpening } from './renderDaylight';

/** Resolved product and opening facts are external to the stored scene. No view state or expiring URLs. */
export interface BakeLightingFacts {
  fixtures: readonly (Omit<RenderLight, 'customIesUrl'> & { photometry?: string })[];
  openings: readonly RenderDaylightOpening[];
  openDoors?: Readonly<Record<string, boolean | undefined>>;
  /** Stable identities of placed models, common to mobile and desktop derivatives. */
  models?: readonly { id: string; assetId?: string; version?: number; available: boolean; validatedId?: string }[];
}

/**
 * S7-04 (Işık-4): Shared canonical bake signature payload builder.
 *
 * Pure synchronous TypeScript (no WebCrypto / DOM dependency) so `@keyif/web` and `apps/mobile`
 * hash the exact same UTF-8 payload with SHA-256.
 *
 * Uses a denylist approach: ALL lighting-affecting fields of `RoomDocument` and `SceneDocument`
 * are included by default (with 4-decimal float quantization and deterministic collection sorting),
 * and ONLY explicitly non-lighting view/provenance fields are stripped.
 */
/**
 * Bumped when a bake's output changes for the same scene, so older bakes read as stale and get re-baked.
 * 3 (S7-06, owner 2026-12-14): display exposure, HDR headroom encoding, planar/unwrapped UVs, 84 tpm shell (manifest v2).
 * 4 (LV-9 Faz 1, owner 2026-12-15): directional sun, multi-bulb chandeliers, physical lamp glow.
 * 5 (LV-10): inward ceiling normals, calibrated fixture positions, profiles, material roles and fixed illumination colour.
 */
export const BAKE_SIGNATURE_VERSION = 5;

function quantizeNumber(n: number): number {
  if (!Number.isFinite(n)) return 0;
  const q = Math.round(n * 1e4) / 1e4;
  return Object.is(q, -0) ? 0 : q;
}

const cmpCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function stableKeyOf(item: unknown, parentKey?: string): string | null {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
  const obj = item as Record<string, unknown>;
  // RoomDocument.walls is positionally aligned to floorPolygon edges; only sort walls keyed by wallIndex.
  if (parentKey === 'walls') {
    return typeof obj.wallIndex === 'number' ? `wallIndex:${String(obj.wallIndex).padStart(6, '0')}` : null;
  }
  if (typeof obj.id === 'string') return `id:${obj.id}`;
  if (typeof obj.capturedId === 'string') return `capturedId:${obj.capturedId}`;
  if (typeof obj.itemId === 'string') return `itemId:${obj.itemId}`;
  if (typeof obj.openingId === 'string') return `openingId:${obj.openingId}`;
  if (typeof obj.structureId === 'string') return `structureId:${obj.structureId}`;
  if (typeof obj.wallIndex === 'number') return `wallIndex:${String(obj.wallIndex).padStart(6, '0')}`;
  return null;
}

/**
 * Key names whose array values are unordered sets of keyed records (or string IDs) and should be
 * canonically sorted so reordering them in memory never causes false invalidation.
 * Ordered geometric arrays (e.g. `floorPolygon`, `points`, `polygon`, `layers`) keep their order.
 */
const SORTABLE_COLLECTION_KEYS = new Set([
  'items',
  'walls',
  'structureFinishes',
  'openings',
  'structures',
  'structureOpenings',
  'raisedAreas',
  'ceilingAreas',
  'capturedObjects',
  'capturedEdits',
  'curtainRails',
  'kitchenRuns',
  'compositions',
  'designZones',
  'fixtures',
  'models',
  'defaultSpotIds',
]);

function canonicalize(value: unknown, parentKey?: string): unknown {
  if (value === null || value === undefined) return undefined;
  if (typeof value === 'number') return quantizeNumber(value);
  if (typeof value === 'boolean' || typeof value === 'string') return value;

  if (Array.isArray(value)) {
    const mapped = value.map((entry) => canonicalize(entry));
    if (parentKey && SORTABLE_COLLECTION_KEYS.has(parentKey)) {
      if (mapped.every((v) => typeof v === 'string')) {
        return [...(mapped as string[])].sort(cmpCodeUnit);
      }
      const keyed = mapped.map((entry) => ({ entry, key: stableKeyOf(entry, parentKey) }));
      if (keyed.every((k) => k.key !== null)) {
        keyed.sort((a, b) => cmpCodeUnit(a.key!, b.key!));
        return keyed.map((k) => k.entry);
      }
    }
    return mapped;
  }

  if (typeof value === 'object') {
    const src = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    const keys = Object.keys(src).sort(cmpCodeUnit);
    for (const k of keys) {
      const v = canonicalize(src[k], k);
      if (v !== undefined) out[k] = v;
    }
    return out;
  }

  return undefined;
}

function stripNonLightingRoomFields(room: Partial<RoomDocument>): Record<string, unknown> {
  const { schemaVersion: _sv, source: _src, originClass: _oc, ...rest } = room as Record<string, unknown>;
  void _sv;
  void _src;
  void _oc;
  return rest;
}

function stripNonLightingSceneFields(scene: Partial<SceneDocument>): Record<string, unknown> {
  const {
    schemaVersion: _sv,
    roomId: _rid,
    cameras: _cams,
    electrical: _points,
    lighting,
    items,
    ...rest
  } = scene as Record<string, unknown>;
  void _sv;
  void _rid;
  void _cams;
  void _points;

  const clean: Record<string, unknown> = { ...rest };

  if (Array.isArray(items)) {
    clean.items = items.map((item) => {
      if (!item || typeof item !== 'object') return item;
      const { origin: _origin, ...itemRest } = item as Record<string, unknown>;
      void _origin;
      return itemRest;
    });
  }

  if (lighting && typeof lighting === 'object') {
    const {
      preset: _preset,
      fixtureItemId: _fixtureItemId,
      exterior,
      defaultSpotsOn,
      builtInLedOn,
      capturedLightsOn,
      ...lightingRest
    } = lighting as Record<string, unknown>;
    void _fixtureItemId;

    const cleanLighting: Record<string, unknown> = {
      ...lightingRest,
      defaultSpotsOn: defaultSpotsOn ?? true,
      builtInLedOn: builtInLedOn ?? true,
      capturedLightsOn: capturedLightsOn ?? true,
    };

    if (exterior && typeof exterior === 'object') {
      // LV-10: the saved mode owns its custom intensity and Kelvin. Local day/night inspection
      // is kept outside the scene. A legacy preset matters only when the scene lacks an exterior.
      cleanLighting.exterior = exterior;
    } else {
      cleanLighting.preset = _preset;
    }

    clean.lighting = cleanLighting;
  }

  return clean;
}

/**
 * Produces a deterministic, canonical JSON string representing every lighting-affecting field
 * of `(room, scene)`. Hash its UTF-8 bytes with SHA-256 to obtain the 64-char `sceneSignature`.
 */
export function canonicalBakePayload(
  room: Partial<RoomDocument>,
  scene: Partial<SceneDocument>,
  lightingFacts?: BakeLightingFacts,
): string {
  const normalized = canonicalize({
    v: BAKE_SIGNATURE_VERSION,
    room: stripNonLightingRoomFields(room),
    scene: stripNonLightingSceneFields(scene),
    ...(lightingFacts ? { lightingFacts } : {}),
  });
  return JSON.stringify(normalized);
}
