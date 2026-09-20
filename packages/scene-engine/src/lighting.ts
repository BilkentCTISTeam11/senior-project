import { type AnchorType, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { wallsOf } from './polygon';

export type FixtureType =
  | 'NONE'
  | 'CHANDELIER'
  | 'PENDANT'
  | 'SPOT'
  | 'LED_STRIP'
  | 'FLOOR_LAMP'
  | 'TABLE_LAMP'
  | 'SCONCE';
export type DeviceTier = 'desktop' | 'touch';

export interface FixtureDims {
  productId: string;
  fixtureType: FixtureType;
  width: number;
  depth: number;
  height: number;
  anchorType: AnchorType;
}

export interface FixtureProfile {
  heightFactor: number;
  offsetY: number;
  offsetOut: number;
  gain: number;
  distance: number;
  shadowRank: number;
}

export const FIXTURE_PROFILES: Record<FixtureType, FixtureProfile> = {
  NONE: { heightFactor: 0, offsetY: 0, offsetOut: 0, gain: 0, distance: 0, shadowRank: Infinity },
  CHANDELIER: { heightFactor: 0, offsetY: -0.06, offsetOut: 0, gain: 1, distance: 10, shadowRank: 0 },
  PENDANT: { heightFactor: 0, offsetY: -0.05, offsetOut: 0, gain: 0.8, distance: 8, shadowRank: 1 },
  SPOT: { heightFactor: 0, offsetY: -0.02, offsetOut: 0, gain: 0.5, distance: 6, shadowRank: 2 },
  LED_STRIP: { heightFactor: 0.5, offsetY: 0, offsetOut: 0, gain: 0.25, distance: 3, shadowRank: 6 },
  FLOOR_LAMP: { heightFactor: 1, offsetY: -0.12, offsetOut: 0, gain: 0.55, distance: 6, shadowRank: 3 },
  TABLE_LAMP: { heightFactor: 1, offsetY: -0.08, offsetOut: 0, gain: 0.35, distance: 4, shadowRank: 4 },
  SCONCE: { heightFactor: 0.6, offsetY: 0, offsetOut: 0.12, gain: 0.3, distance: 4, shadowRank: 5 },
};

export const INTERIOR_SLOTS = 4;
export const POINT_DECAY = 2;

export interface LightBudget {
  interiorSlots: number;
  interiorShadows: number;
  exteriorShadows: 1;
  shadowMapSize: number;
}

export function lightBudget(tier: DeviceTier): LightBudget {
  return {
    interiorSlots: INTERIOR_SLOTS,
    interiorShadows: tier === 'desktop' ? 2 : 1,
    exteriorShadows: 1,
    shadowMapSize: tier === 'desktop' ? 1024 : 512,
  };
}

export interface RoomBounds {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  cx: number;
  cz: number;
  height: number;
  radius: number;
}

export function roomBounds(room: RoomDocument): RoomBounds {
  const xs = room.floorPolygon.map((point) => point[0]);
  const zs = room.floorPolygon.map((point) => point[1]);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minZ = Math.min(...zs);
  const maxZ = Math.max(...zs);
  const cx = (minX + maxX) / 2;
  const cz = (minZ + maxZ) / 2;
  return {
    minX,
    maxX,
    minZ,
    maxZ,
    cx,
    cz,
    height: room.ceilingHeight,
    radius: Math.hypot(maxX - minX, maxZ - minZ) / 2,
  };
}

export interface ResolvedFixtureLight {
  itemId: string;
  slot: number;
  fixtureType: FixtureType;
  position: [number, number, number];
  color: string;
  intensity: number;
  distance: number;
  decay: number;
  castShadow: boolean;
}

export function resolveFixtureLights(input: {
  room: RoomDocument;
  scene: SceneDocument;
  fixtures: ReadonlyMap<string, FixtureDims>;
  preset: { fixtureColor: string; fixtureIntensity: number };
  budget: LightBudget;
}): ResolvedFixtureLight[] {
  const bounds = roomBounds(input.room);
  const fixtureOverrides = new Map(input.scene.lighting.fixtures?.map((fixture) => [fixture.itemId, fixture]));
  const candidates = input.scene.items.flatMap((item) => {
    const dims = input.fixtures.get(item.productId);
    if (!dims || !isFixtureType(dims.fixtureType) || dims.fixtureType === 'NONE') return [];
    const override = fixtureOverrides.get(item.id);
    if (override?.on === false) return [];
    const profile = FIXTURE_PROFILES[dims.fixtureType];
    const wall = item.wallIndex === undefined ? undefined : wallsOf(input.room.floorPolygon)[item.wallIndex];
    const position: [number, number, number] = [
      item.position.x + (wall?.inwardNormal[0] ?? 0) * profile.offsetOut,
      item.position.y + dims.height * profile.heightFactor + profile.offsetY,
      item.position.z + (wall?.inwardNormal[1] ?? 0) * profile.offsetOut,
    ];
    return [{ item, dims, override, profile, position }];
  });
  candidates.sort((a, b) => {
    const legacy = input.scene.lighting.fixtureItemId;
    const aPriority = a.item.id === legacy ? -1 : a.profile.shadowRank;
    const bPriority = b.item.id === legacy ? -1 : b.profile.shadowRank;
    if (aPriority !== bPriority) return aPriority - bPriority;
    const aDistance = (a.position[0] - bounds.cx) ** 2 + (a.position[2] - bounds.cz) ** 2;
    const bDistance = (b.position[0] - bounds.cx) ** 2 + (b.position[2] - bounds.cz) ** 2;
    if (aDistance !== bDistance) return aDistance - bDistance;
    return a.item.id.localeCompare(b.item.id);
  });
  return candidates.slice(0, input.budget.interiorSlots).map((candidate, slot) => ({
    itemId: candidate.item.id,
    slot,
    fixtureType: candidate.dims.fixtureType,
    position: candidate.position,
    color:
      candidate.override?.colorTemp === undefined
        ? input.preset.fixtureColor
        : kelvinToHex(candidate.override.colorTemp),
    intensity: input.preset.fixtureIntensity * candidate.profile.gain * (candidate.override?.intensity ?? 1),
    distance: candidate.profile.distance,
    decay: POINT_DECAY,
    castShadow: slot < input.budget.interiorShadows,
  }));
}

function isFixtureType(value: string): value is FixtureType {
  return value in FIXTURE_PROFILES;
}

export interface ExteriorLightParams {
  direction: readonly [number, number, number];
  intensity: number;
  color: string;
}

export function exteriorLight(
  room: RoomDocument,
  params: ExteriorLightParams,
  budget: LightBudget,
) {
  const bounds = roomBounds(room);
  const length = Math.hypot(...params.direction) || 1;
  const direction = params.direction.map((value) => value / length) as [number, number, number];
  const distance = Math.max(6, bounds.radius * 3 + bounds.height);
  const target: [number, number, number] = [bounds.cx, bounds.height / 2, bounds.cz];
  const extent = bounds.radius * 1.25 + 0.5;
  return {
    position: [
      target[0] + direction[0] * distance,
      target[1] + direction[1] * distance,
      target[2] + direction[2] * distance,
    ] as [number, number, number],
    target,
    intensity: params.intensity,
    color: params.color,
    shadow: {
      left: -extent,
      right: extent,
      top: extent,
      bottom: -extent,
      near: 0.5,
      far: distance + bounds.radius * 2 + bounds.height,
      mapSize: budget.shadowMapSize,
      bias: -0.0005,
      normalBias: 0.03,
    },
  };
}

/** Approximate black-body colour in sRGB, clamped to the supported fixture range. */
export function kelvinToHex(kelvin: number): string {
  const temperature = Math.max(2000, Math.min(6500, kelvin)) / 100;
  let red: number;
  let green: number;
  let blue: number;
  if (temperature <= 66) {
    red = 255;
    green = 99.4708025861 * Math.log(temperature) - 161.1195681661;
    blue = temperature <= 19 ? 0 : 138.5177312231 * Math.log(temperature - 10) - 305.0447927307;
  } else {
    red = 329.698727446 * (temperature - 60) ** -0.1332047592;
    green = 288.1221695283 * (temperature - 60) ** -0.0755148492;
    blue = 255;
  }
  const channel = (value: number) => Math.round(Math.max(0, Math.min(255, value))).toString(16).padStart(2, '0');
  return `#${channel(red)}${channel(green)}${channel(blue)}`;
}
