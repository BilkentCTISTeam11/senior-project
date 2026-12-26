import { designLayerIssues, designOf, distancePointToSegment, effectiveRoom, frameGapOf, frameProfileGeometry, frameSlabOf, hasFrameEffect, lightLineRuns, pointInPolygon, resolveWall, SHADOW_GAP_PROFILE, SLOT_PROFILE, snapDesignZones } from '@keyif/scene-engine';
import { DESIGN_LIMITS, DesignZoneSchema, isDesignZoneOfKind, LIGHT_LINE_LIMITS, type DesignZone, type LightLine, type LightLineEdge, type RoomDocument, type SceneDocument, type Vec2 } from '@keyif/scene-schema';
import { useEditorStore } from '../editor.store';
import { commitLayer, newZoneId, zonesOf } from '../designZones/designZoneActions';

/**
 * CV3-11-5: the commands of the "Gizli aydınlatma hatları" section (cove, shadow gap, slot and washer). Every write is ONE `commitLayer` (one undo step). A line
 * the engine would refuse (`LIGHT_*`, the layer caps) is not committed, since a refused line is not drawn and blocks the save: the refusal comes
 * back as a notice with the engine's code.
 */
export interface LineNotice {
  code: string;
  params?: Record<string, string | number> | undefined;
}

/** The shortest gap the steppers lay (cm): the wall tool's shortest panel. */
export const GAP_MIN_CM = 20;

const ed = () => useEditorStore.getState();
const r2 = (n: number) => Math.round(n * 100) / 100;

export const lightLinesOf = (zones: readonly DesignZone[]): LightLine[] => zones.filter((z): z is LightLine => isDesignZoneOfKind(z, 'LIGHT_LINE'));

export interface AppliedFrame {
  zoneId?: string;
  /** The places a cove LED can sit at: the lip at the end, the gap between two steps. */
  hasLip: boolean;
  hasGap: boolean;
  /** Whether the frame's steps fit the room: if not, neither place can hold a line. */
  fits: boolean;
}
/** The ceiling frame the room shows: its own (`zoneId` absent), else the preset's that applies (only one frame can). */
export function appliedFrame(room: RoomDocument, scene: SceneDocument): AppliedFrame | null {
  const frame = room.ceilingFrame ?? effectiveRoom(room, scene).ceilingFrame;
  if (!frame) return null;
  const places = { hasLip: frameSlabOf(frame) !== null, hasGap: frameGapOf(frame) !== null, fits: frameProfileGeometry(room.floorPolygon, frame).ok };
  if (room.ceilingFrame) return places;
  const wanted = JSON.stringify(frame);
  const preset = scene.designZones?.find((z) => isDesignZoneOfKind(z, 'CEILING_PRESET') && z.frame !== undefined && JSON.stringify(z.frame) === wanted);
  return preset ? { zoneId: preset.id, ...places } : null;
}

/** The live issues of the stored layer (the same computation the save runs). */
export function lineIssues(room: RoomDocument, scene: SceneDocument, baseline: readonly DesignZone[] | undefined | null) {
  if (!scene.designZones?.length) return [];
  return designLayerIssues(scene.designZones, designOf(effectiveRoom(room, scene)), [...(baseline ?? [])]);
}

export function commitLines(next: readonly DesignZone[], touchedId: string | null): LineNotice | null {
  const { room, scene } = ed();
  if (!room || !scene) return null;
  const touched = next.find((z) => z.id === touchedId);
  if (touched) {
    if (!DesignZoneSchema.safeParse(touched).success) return { code: 'DESIGN_ZONE_GEOMETRY' };
    const snapped = (snapDesignZones(next, room.floorPolygon, room.walls) ?? []) as DesignZone[];
    // The stored layer as the previous one: only what this change breaks (or grows past a cap) is a BLOCK.
    const issue = designLayerIssues(snapped, designOf(effectiveRoom(room, { ...scene, designZones: snapped })), [...zonesOf()]).find(
      (i) => i.severity === 'BLOCK' && (i.zoneIds.length === 0 || i.zoneIds.includes(touched.id)),
    );
    if (issue) return { code: issue.code, params: issue.details };
  }
  commitLayer(next);
  return null;
}

/** Whether `z` is the cove LED at one place of a frame: its lip (`gap` absent) or the gap between two of its steps. */
export const isCoveAt = (z: DesignZone, frameZoneId: string | undefined, gap?: 1): boolean =>
  isDesignZoneOfKind(z, 'LIGHT_LINE') && z.type === 'COVE' && z.host.kind === 'FRAME' && z.host.zoneId === frameZoneId && z.gap === gap;

/** "Kartonpiyer LED" at one place of a frame (`frameZoneId` absent = the room's own). The line at the other place stays as it is, with its id. */
export function setCove(frameZoneId: string | undefined, on: boolean, gap?: 1): LineNotice | null {
  const zones = zonesOf();
  const mine = (z: DesignZone) => isCoveAt(z, frameZoneId, gap);
  if (!on) return commitLines(zones.filter((z) => !mine(z)), null);
  if (zones.some(mine)) return null;
  const line: LightLine = { id: newZoneId(), kind: 'LIGHT_LINE', type: 'COVE', ...(gap ? { gap } : {}), host: { kind: 'FRAME', ...(frameZoneId !== undefined ? { zoneId: frameZoneId } : {}) } };
  return commitLines([...zones, line], line.id);
}

/** A wall-hosted line's host: a shadow gap, or a washer (`edge` CEILING, with its `offset` from the wall). */
export interface WallSpec {
  wallId: string;
  from: number;
  to: number;
  edge: LightLineEdge;
  offset?: number;
}
export type WallLineType = 'SHADOW_GAP' | 'WASHER';

/** A ceiling frame covers every wall's top: the engine refuses a ceiling gap there (`LIGHT_LINE_UNDER_FRAME`). */
export function underFrame(room: RoomDocument, scene: SceneDocument): boolean {
  const frame = effectiveRoom(room, scene).ceilingFrame;
  return frame !== undefined && hasFrameEffect(frame);
}

/** The whole wall (so gaps of neighbouring walls meet in the corner), else its longest stretch no door or window cuts the groove of. */
export function defaultGapSpan(room: RoomDocument, scene: SceneDocument, wallId: string, edge: LightLineEdge): { from: number; to: number } | null {
  const ref = resolveWall(room, { wallId });
  if (!ref || (edge === 'CEILING' && underFrame(room, scene))) return null;
  const length = ref.segment.length;
  const band = edge === 'CEILING' ? [room.ceilingHeight - SHADOW_GAP_PROFILE.width, room.ceilingHeight] : [0, SHADOW_GAP_PROFILE.width];
  const cut = effectiveRoom(room, scene)
    .openings.filter((o) => o.wallIndex === ref.index && Math.min(band[1]!, o.sillHeight + o.height) - Math.max(band[0]!, o.sillHeight) > 0.001)
    .map((o) => [o.offset, o.offset + o.width] as const)
    .sort((a, b) => a[0] - b[0]);
  let best: { from: number; to: number } | null = null;
  let cursor = 0;
  for (const [a, b] of [...cut, [length, length] as const]) {
    const from = Math.ceil(cursor * 100 - 1e-6) / 100 + 0; // + 0: never -0
    const to = a >= length - 1e-6 ? length : Math.floor(a * 100 + 1e-6) / 100;
    if (to - from >= GAP_MIN_CM / 100 - 1e-6 && (!best || to - from > best.to - best.from)) best = { from, to };
    cursor = Math.max(cursor, b);
  }
  return best;
}

const wallLine = (type: WallLineType, id: string, spec: WallSpec): LightLine => ({ id, kind: 'LIGHT_LINE', type, host: { kind: 'WALL', ...spec } });

function create(line: LightLine): { id: string } | { notice: LineNotice } {
  const notice = commitLines([...zonesOf(), line], line.id);
  return notice ? { notice } : { id: line.id };
}
const replace = (line: LightLine): LineNotice | null =>
  commitLines(
    zonesOf().map((z) => (z.id === line.id ? line : z)),
    line.id,
  );

/** A new shadow gap or washer. */
export const createWallLine = (type: WallLineType, spec: WallSpec) => create(wallLine(type, newZoneId(), spec));
export const setWallLine = (type: WallLineType, id: string, spec: WallSpec): LineNotice | null => replace(wallLine(type, id, spec));

/**
 * A new washer from the wall pick. A ceiling frame covers the default offset (30 cm) and, on a short wall, the default span's ends: when the
 * frame is the ONLY cause of the refusal (the picked spec is clean without it), the span is inset by the frame's width and the first offset
 * outward, in 5 cm steps, is taken, and `moved` says where it went. A dropped area, a column or a skylight never moves the line: neither as the
 * cause of the first refusal nor in the way of a later offset. When nothing fits, the refusal of the picked spec comes back.
 */
export function createWasher(spec: WallSpec): { id: string; moved?: { offset: number; from: number; to: number } } | { notice: LineNotice } {
  const first = createWallLine('WASHER', spec);
  const { room, scene } = ed();
  if ('id' in first || first.notice.code !== 'LIGHT_SLOT_CROSSES_PLANE' || !room || !scene) return first;
  const merged = effectiveRoom(room, scene);
  const frame = merged.ceilingFrame;
  if (!frame || !hasFrameEffect(frame)) return first;
  const bare = { ...merged, ceilingFrame: undefined };
  const cleanWithoutFrame = (s: WallSpec) => lightLineRuns(wallLine('WASHER', 'probe', s), bare, { ceilingOpenings: designOf(merged).ceilingOpenings }).ok;
  if (!cleanWithoutFrame(spec)) return first;
  const inset = Math.ceil(frame.width * 100 - 1e-6) / 100;
  const length = resolveWall(room, { wallId: spec.wallId })?.segment.length ?? spec.to;
  const from = Math.max(spec.from, inset);
  const to = Math.min(spec.to, floorCm(length - inset));
  if (to - from < LINE_MIN - 1e-6) return first;
  const start = spec.offset ?? LIGHT_LINE_LIMITS.washerOffset[2];
  for (let cm = Math.round(start * 100); cm <= Math.round(LIGHT_LINE_LIMITS.washerOffset[1] * 100); cm += 5) {
    const next = { ...spec, from, to, offset: cm / 100 };
    if (!cleanWithoutFrame(next)) break;
    const made = createWallLine('WASHER', next);
    if ('id' in made) return { ...made, moved: { offset: next.offset, from, to } };
  }
  return first;
}

/** A stepper's span: inside the wall and at least `GAP_MIN_CM`; an edge change takes the new edge's default when the span was the old one's. */
export function patchGap(spec: WallSpec, patch: Partial<Pick<WallSpec, 'from' | 'to' | 'edge'>>): WallSpec {
  const { room, scene } = ed();
  if (!room || !scene) return spec;
  const length = resolveWall(room, { wallId: spec.wallId })?.segment.length ?? spec.to;
  const min = GAP_MIN_CM / 100;
  const next = { ...spec, ...patch };
  if (patch.from !== undefined) next.from = r2(Math.max(0, Math.min(patch.from, spec.to - min)));
  if (patch.to !== undefined) next.to = Math.min(length, Math.max(r2(patch.to), spec.from + min));
  if (patch.edge !== undefined && patch.edge !== spec.edge) {
    const old = defaultGapSpan(room, scene, spec.wallId, spec.edge);
    if (old && Math.abs(old.from - spec.from) < 0.006 && Math.abs(old.to - spec.to) < 0.006) Object.assign(next, defaultGapSpan(room, scene, spec.wallId, patch.edge));
  }
  return next;
}

const floorCm = (m: number) => Math.floor(m * 100 + 1e-6) / 100;
const [LINE_MIN, LINE_MAX] = LIGHT_LINE_LIMITS.length;
const CLEAR = LIGHT_LINE_LIMITS.wallClearance;

/** The wall less the clearance at both ends (the engine refuses ends nearer a wall), at most the longest line, centred. */
export function defaultWasherSpan(room: RoomDocument, wallId: string): { from: number; to: number } | null {
  const ref = resolveWall(room, { wallId });
  if (!ref) return null;
  let from: number = CLEAR;
  let to = floorCm(ref.segment.length - CLEAR);
  if (to - from > LINE_MAX) {
    from = r2((ref.segment.length - LINE_MAX) / 2);
    to = r2(from + LINE_MAX);
  }
  return to - from >= LINE_MIN - 1e-6 ? { from, to } : null;
}

export function patchWasher(spec: WallSpec, patch: Partial<Pick<WallSpec, 'from' | 'to' | 'offset'>>): WallSpec {
  const { room } = ed();
  if (!room) return spec;
  const end = floorCm((resolveWall(room, { wallId: spec.wallId })?.segment.length ?? spec.to + CLEAR) - CLEAR);
  // A wall shortened under a stored washer, with no legal span left: nothing to step to (only remove).
  if ((patch.from !== undefined || patch.to !== undefined) && end - CLEAR < LINE_MIN - 1e-6) return spec;
  const next = { ...spec, ...patch };
  if (patch.from !== undefined) next.from = r2(Math.max(CLEAR, spec.to - LINE_MAX, Math.min(patch.from, spec.to - LINE_MIN)));
  if (patch.to !== undefined) next.to = r2(Math.min(end, spec.from + LINE_MAX, Math.max(patch.to, spec.from + LINE_MIN)));
  if (patch.offset !== undefined) next.offset = r2(Math.max(LIGHT_LINE_LIMITS.washerOffset[0], Math.min(LIGHT_LINE_LIMITS.washerOffset[1], patch.offset)));
  // A step never moves an end against the pressed direction (a stored out-of-range span would otherwise jump).
  for (const key of ['from', 'to'] as const) {
    const asked = patch[key];
    if (asked !== undefined && (asked - spec[key]) * (next[key] - spec[key]) < 0) next[key] = spec[key];
  }
  return next;
}

/** The slot widths of the chips, metres (3 / 5 / 8 cm). */
export const SLOT_WIDTHS = [SLOT_PROFILE.width[0], SLOT_PROFILE.width[2], 0.08] as const;

export interface SlotSpec {
  a: Vec2;
  b: Vec2;
  width: number;
}

const slotLine = (id: string, { a, b, width }: SlotSpec): LightLine => ({ id, kind: 'LIGHT_LINE', type: 'SLOT', width, host: { kind: 'CEILING', a, b } });
export const createSlot = (spec: SlotSpec) => create(slotLine(newZoneId(), spec));
export const setSlot = (id: string, spec: SlotSpec): LineNotice | null => replace(slotLine(id, spec));

/** The distance of a plan point from the room outline; negative outside the room. */
export function wallDistance(p: Vec2, polygon: readonly Vec2[]): number {
  const d = Math.min(...polygon.map((q, i) => distancePointToSegment(p, q, polygon[(i + 1) % polygon.length]!)));
  return pointInPolygon(p, polygon) ? d : -d;
}

/** A tapped end `b` within 4 degrees of the plan's axes from `a` is made straight: two fingers rarely hit the same centimetre. */
export function alignEnd(a: Vec2, b: Vec2): Vec2 {
  const dx = Math.abs(b[0] - a[0]);
  const dz = Math.abs(b[1] - a[1]);
  const slack = Math.tan((4 * Math.PI) / 180);
  if (dz <= dx * slack) return [b[0], a[1]];
  if (dx <= dz * slack) return [a[0], b[1]];
  return b;
}

/** The caps that stop a new line: the design's 24 lines, and for a slot also its 12 segments. */
export function lineCap(lines: readonly LightLine[], type: LightLine['type']): 'capLines' | 'capSlots' | null {
  if (lines.length >= DESIGN_LIMITS.lightLines) return 'capLines';
  return type === 'SLOT' && lines.filter((l) => l.type === 'SLOT').length >= LIGHT_LINE_LIMITS.slotsPerDesign ? 'capSlots' : null;
}

export function removeLine(id: string): void {
  commitLines(
    zonesOf().filter((z) => z.id !== id),
    null,
  );
}
