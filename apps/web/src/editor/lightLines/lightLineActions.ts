import { designLayerIssues, designOf, effectiveRoom, frameSlabOf, hasFrameEffect, resolveWall, SHADOW_GAP_PROFILE, snapDesignZones } from '@keyif/scene-engine';
import { DesignZoneSchema, isDesignZoneOfKind, type DesignZone, type LightLine, type LightLineEdge, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { useEditorStore } from '../editor.store';
import { commitLayer, newZoneId, zonesOf } from '../designZones/designZoneActions';

/**
 * CV3-11-5: the commands of the "Gizli aydınlatma hatları" section (cove and shadow gap). Every write is ONE `commitLayer` (one undo step). A line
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

/** The ceiling frame the room shows: its own (`zoneId` absent), else the preset's that applies (only one frame can). */
export function appliedFrame(room: RoomDocument, scene: SceneDocument): { zoneId?: string; hasLip: boolean } | null {
  const frame = room.ceilingFrame ?? effectiveRoom(room, scene).ceilingFrame;
  if (!frame) return null;
  const hasLip = frameSlabOf(frame) !== null;
  if (room.ceilingFrame) return { hasLip };
  const wanted = JSON.stringify(frame);
  const preset = scene.designZones?.find((z) => isDesignZoneOfKind(z, 'CEILING_PRESET') && z.frame !== undefined && JSON.stringify(z.frame) === wanted);
  return preset ? { zoneId: preset.id, hasLip } : null;
}

/** The live issues of the stored layer (the same computation the save runs). */
export function lineIssues(room: RoomDocument, scene: SceneDocument, baseline: readonly DesignZone[] | undefined | null) {
  if (!scene.designZones?.length) return [];
  return designLayerIssues(scene.designZones, designOf(effectiveRoom(room, scene)), [...(baseline ?? [])]);
}

function commitLines(next: readonly DesignZone[], touchedId: string | null): LineNotice | null {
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

/** "Kartonpiyer LED" of one frame (`frameZoneId` absent = the room's own). */
export function setCove(frameZoneId: string | undefined, on: boolean): LineNotice | null {
  const zones = zonesOf();
  const mine = (z: DesignZone) => isDesignZoneOfKind(z, 'LIGHT_LINE') && z.type === 'COVE' && z.host.kind === 'FRAME' && z.host.zoneId === frameZoneId;
  if (!on) return commitLines(zones.filter((z) => !mine(z)), null);
  if (zones.some(mine)) return null;
  const line: LightLine = { id: newZoneId(), kind: 'LIGHT_LINE', type: 'COVE', host: { kind: 'FRAME', ...(frameZoneId !== undefined ? { zoneId: frameZoneId } : {}) } };
  return commitLines([...zones, line], line.id);
}

export interface GapSpec {
  wallId: string;
  from: number;
  to: number;
  edge: LightLineEdge;
}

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

const gapLine = (id: string, spec: GapSpec): LightLine => ({ id, kind: 'LIGHT_LINE', type: 'SHADOW_GAP', host: { kind: 'WALL', ...spec } });

/** A new shadow gap. */
export function createGap(spec: GapSpec): { id: string } | { notice: LineNotice } {
  const id = newZoneId();
  const notice = commitLines([...zonesOf(), gapLine(id, spec)], id);
  return notice ? { notice } : { id };
}

export const setGap = (id: string, spec: GapSpec): LineNotice | null =>
  commitLines(
    zonesOf().map((z) => (z.id === id ? gapLine(id, spec) : z)),
    id,
  );

/** A stepper's span: inside the wall and at least `GAP_MIN_CM`; an edge change takes the new edge's default when the span was the old one's. */
export function patchGap(spec: GapSpec, patch: Partial<Pick<GapSpec, 'from' | 'to' | 'edge'>>): GapSpec {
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

export function removeLine(id: string): void {
  commitLines(
    zonesOf().filter((z) => z.id !== id),
    null,
  );
}
