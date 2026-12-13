import { rotateY, type SpaceKind } from '@keyif/scene-schema';
import type { CaptureHomeRoomBody } from './homeCapture.api';
import type { HomeCaptureChip, HomeCaptureLayoutFile, HomeCapturePlacement } from './homeCapture';

/** P3-2 §4.2 placement (room local → home frame), level heights and names, chips → spaces. Pure. */

export type RoomType = NonNullable<CaptureHomeRoomBody['roomType']>;

/** `normalizeCapture`'s frame: local = rotateY(p, rotation) − (minX, minZ) (§4.2). */
export interface CaptureFrame {
  rotation: number;
  minX: number;
  minZ: number;
  floorY: number;
}
export interface SpacePlacement {
  x: number;
  z: number;
  rotationY: number;
}

/** §2.2 chip → space mapping (D2: Bahçe is not a chip). */
export const CHIP_SPACE: Record<HomeCaptureChip, { kind: SpaceKind; roomType: RoomType | null }> = {
  living: { kind: 'ROOM', roomType: 'LIVING' },
  kitchen: { kind: 'ROOM', roomType: 'KITCHEN' },
  dining: { kind: 'ROOM', roomType: 'DINING' },
  bedroom: { kind: 'ROOM', roomType: 'BEDROOM' },
  kids: { kind: 'ROOM', roomType: 'KIDS' },
  study: { kind: 'ROOM', roomType: 'STUDY' },
  bathroom: { kind: 'ROOM', roomType: 'BATHROOM' },
  wc: { kind: 'ROOM', roomType: 'WC' },
  laundry: { kind: 'ROOM', roomType: 'LAUNDRY' },
  corridor: { kind: 'CORRIDOR', roomType: 'HALLWAY' },
  stairs: { kind: 'STAIR_HALL', roomType: null },
  entrance: { kind: 'ROOM', roomType: 'ENTRANCE' },
  balcony: { kind: 'OUTDOOR', roomType: 'OUTDOOR' },
  terrace: { kind: 'OUTDOOR', roomType: 'TERRACE' }, // display only: never a picker option (Rev 3)
  storage: { kind: 'OTHER', roomType: null },
  other: { kind: 'OTHER', roomType: null },
};
export function chipSpace(chip: HomeCaptureChip | null | undefined): { kind: SpaceKind; roomType: RoomType | null } {
  return chip && chip in CHIP_SPACE ? CHIP_SPACE[chip] : { kind: 'ROOM', roomType: null };
}
/** Chips that share their space values with another chip; the generic one is shown when nothing else decides. */
const GENERIC_CHIP: Partial<Record<HomeCaptureChip, HomeCaptureChip>> = { storage: 'other' };
/** True when two chips map to the same space values (`storage` ↔ `other`, P3-2f6d). */
export function sameChipSpace(a: HomeCaptureChip | null | undefined, b: HomeCaptureChip | null | undefined): boolean {
  if (!a || !b) return false;
  const left = chipSpace(a), right = chipSpace(b);
  return left.kind === right.kind && left.roomType === right.roomType;
}
/**
 * The chip a space shows in review, or null. `preferred` (the ledger's chip) wins when it maps to the same space
 * values; otherwise an ambiguous pair gives the generic chip (`OTHER` + null → `other`, P3-2f6d).
 */
export function spaceChip(kind: SpaceKind, roomType: RoomType | null, preferred?: HomeCaptureChip | null): HomeCaptureChip | null {
  if (preferred && preferred in CHIP_SPACE && CHIP_SPACE[preferred].kind === kind && CHIP_SPACE[preferred].roomType === roomType) return preferred;
  const match = (Object.keys(CHIP_SPACE) as HomeCaptureChip[]).find(
    (chip) => CHIP_SPACE[chip].kind === kind && CHIP_SPACE[chip].roomType === roomType,
  );
  return match ? GENERIC_CHIP[match] ?? match : null;
}

/**
 * Gauged placement P(p) = rotateY(p, ψ) + t and the normalised frame local = rotateY(p, θ) − m give
 * rotationY = ψ − θ and (x, z) = rotateY(m, ψ − θ) + t, relative to the submitted polygon (§4.2).
 */
export function spacePlacement(frame: Pick<CaptureFrame, 'rotation' | 'minX' | 'minZ'>, placement: Pick<HomeCapturePlacement, 'yaw' | 'x' | 'z'>): SpacePlacement {
  const rotationY = placement.yaw - frame.rotation;
  const [mx, mz] = rotateY([frame.minX, frame.minZ], rotationY);
  return { x: mx + placement.x, z: mz + placement.z, rotationY };
}

const SNAP = 0.05;
const round = (value: number) => Math.round(value * 1000) / 1000;

/** Datum-relative storey floor of a story index; null when the story is not listed. */
export function storyFloorY(layout: Pick<HomeCaptureLayoutFile, 'stories'>, story: number | null): number | null {
  if (story === null || story === undefined) return null;
  const entry = layout.stories.find((s) => s.story === story);
  return entry && Number.isFinite(entry.floorY) ? entry.floorY : null;
}

/** levelElevation = stories[s].floorY; spaceElevation = placement.floorY − stories[story].floorY, 0 within 5 cm. */
export function roomHeights(layout: Pick<HomeCaptureLayoutFile, 'stories'>, story: number | null, placementFloorY: number) {
  const levelElevation = storyFloorY(layout, story) ?? placementFloorY;
  const raw = placementFloorY - levelElevation;
  return { levelElevation: round(levelElevation), elevation: Math.abs(raw) < SNAP ? 0 : round(raw) };
}

export type HomeRoomPlacement =
  | { placed: true; levelElevation: number; x: number; z: number; rotationY: number; elevation: number; estimated: boolean }
  | { placed: false; levelElevation: number };

/**
 * The placement of room `index` from layout.json, or `placed: false` on the last known storey's elevation (or 0, the
 * datum level). A frame is needed to express the gauged placement against the submitted polygon.
 */
export function layoutPlacement(layout: HomeCaptureLayoutFile | null, index: number, frame: CaptureFrame | null | undefined, fallbackElevation = 0): HomeRoomPlacement {
  const room = layout?.rooms.find((r) => r.index === index);
  if (!layout || !room?.placement || !frame) {
    const story = room ? storyFloorY(layout!, room.story) : null;
    return { placed: false, levelElevation: round(story ?? fallbackElevation) };
  }
  const heights = roomHeights(layout, room.story, room.placement.floorY);
  return { placed: true, ...spacePlacement(frame, room.placement), ...heights, estimated: room.estimated };
}

/**
 * P3-5 §3.2: the rigid transform of a resumed session's home frame into the existing home's frame: `home = rotateY(p, yaw) + (dx, dz)`
 * on the plane, `dy` metres up. Not set by 5a (the block placement of 5b writes it); a resumed session without one is laid out unplaced.
 */
export interface ResumeGroup {
  dx: number;
  dz: number;
  yaw: number;
  dy: number;
}

/** Composes the group onto a placement made in the session's frame (before the origin-shift compensation, which is the server's). */
export function applyResumeGroup(placement: HomeRoomPlacement, group: ResumeGroup): HomeRoomPlacement {
  const levelElevation = round(placement.levelElevation + group.dy);
  if (!placement.placed) return { placed: false, levelElevation };
  const [x, z] = rotateY([placement.x, placement.z], group.yaw);
  return { ...placement, levelElevation, x: round(x + group.dx), z: round(z + group.dz), rotationY: placement.rotationY + group.yaw };
}

/** The storey height assumed for a level a resumed scan adds above or below the home's levels (not measured). */
export const NOMINAL_STOREY = 3;
export type ResumeLevelChoice = { key: string; kind: 'level' | 'up' | 'down'; elevation: number; name?: string };
/**
 * P3-5a: where a scan that adds rooms to a home can start: each of the home's levels (lowest first), then a new level above the
 * highest and one below the lowest at the nominal storey height. A home without levels offers no choice (base 0).
 */
export function resumeLevelChoices(levels: readonly { id: string; name: string; elevation: number }[]): ResumeLevelChoice[] {
  if (levels.length === 0) return [];
  const sorted = [...levels].sort((a, b) => a.elevation - b.elevation);
  const cents = (value: number) => Math.round(value * 100) / 100;
  return [
    ...sorted.map((level): ResumeLevelChoice => ({ key: level.id, kind: 'level', elevation: level.elevation, name: level.name })),
    { key: 'new-up', kind: 'up', elevation: cents(sorted[sorted.length - 1]!.elevation + NOMINAL_STOREY) },
    { key: 'new-down', kind: 'down', elevation: cents(sorted[0]!.elevation - NOMINAL_STOREY) },
  ];
}

const LEVEL_TOLERANCE = 0.5;
/** Distinct level elevations (±0.5 m merges), ascending. */
export function distinctElevations(elevations: readonly number[]): number[] {
  const sorted = [...elevations].filter(Number.isFinite).sort((a, b) => a - b);
  const out: number[] = [];
  for (const value of sorted) if (!out.some((e) => Math.abs(e - value) <= LEVEL_TOLERANCE)) out.push(value);
  return out;
}

/**
 * D3 default level names, counted from the datum level (elevation 0): "Zemin kat", above "1. kat", "2. kat"…, below
 * "Bodrum kat", "2. bodrum kat"… `t` resolves `capture.home.levels.*`.
 */
export function defaultLevelName(
  elevation: number,
  all: readonly number[],
  t: (key: string, options?: Record<string, unknown>) => string,
): string {
  if (Math.abs(elevation) <= LEVEL_TOLERANCE) return t('capture.home.levels.ground');
  const levels = distinctElevations([...all, elevation]).filter((e) => Math.abs(e) > LEVEL_TOLERANCE);
  if (elevation > 0) {
    const above = levels.filter((e) => e > 0);
    const rank = above.findIndex((e) => Math.abs(e - elevation) <= LEVEL_TOLERANCE) + 1;
    return t('capture.home.levels.above', { n: rank });
  }
  const below = levels.filter((e) => e < 0).sort((a, b) => b - a);
  const rank = below.findIndex((e) => Math.abs(e - elevation) <= LEVEL_TOLERANCE) + 1;
  return rank <= 1 ? t('capture.home.levels.basement') : t('capture.home.levels.basementN', { n: rank });
}

/** "Yatak odası 2" on repeats; "Oda {n}" without a chip (n = the room's position among live rooms). */
export function roomName(
  rooms: readonly { index: number; chip: HomeCaptureChip | null | undefined }[],
  index: number,
  t: (key: string, options?: Record<string, unknown>) => string,
): string {
  const room = rooms.find((r) => r.index === index);
  if (room?.chip) {
    const label = t(`capture.home.chips.${room.chip}`);
    const same = rooms.filter((r) => r.chip === room.chip && r.index <= index).length;
    return same > 1 ? `${label} ${same}` : label;
  }
  const position = rooms.findIndex((r) => r.index === index);
  return t('capture.home.roomNumbered', { n: (position < 0 ? rooms.length : position) + 1 });
}
