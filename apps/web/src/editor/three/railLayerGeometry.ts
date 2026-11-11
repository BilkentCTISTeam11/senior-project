/**
 * CV2-21b §4.1: the hardware of a curtain rail with two or three layers, as merged world-space geometry (one geometry per material, so a
 * rail costs at most two draw calls). A rail with no `layers` or one layer is NOT built here: it keeps the original meshes (`WallRail`,
 * `CeilingKornis`), unchanged.
 *
 * Wall rail: one 24 mm rod per layer at `railLayerStandoff(rail, k)` with a finial on each end, and brackets that reach to the frontmost
 * rod with a cradle ring per rod. Bracket count `max(2, ceil(L / 1.0) + 1)`, end brackets 0.10 m in from the ends (less on a short rail).
 * Ceiling korniş: one track per layer, clips every 0.8 m deepened to `CLIP.deep + (n - 1) * pitch`.
 */
import { BoxGeometry, type BufferGeometry, CylinderGeometry, Euler, Matrix4, Quaternion, SphereGeometry, TorusGeometry, Vector3 } from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { type CurtainRail } from '@keyif/scene-schema';
import { CURTAIN_LAYER_PITCH, effectiveLayers, railLayerStandoff, railMount, type WallSegment } from '@keyif/scene-engine';

export const ROD_RADIUS = 0.012;
export const FINIAL_RADIUS = 0.022;
/** The wall bracket's arm section, the cradle ring around each rod. */
export const WALL_BRACKET = { wide: 0.018, tall: 0.03 };
export const CRADLE = { radius: 0.017, tube: 0.004 };
export const WALL_BRACKET_SPACING = 1;
/** The ceiling track's own height and depth (its top is flush with the ceiling), the clips that hold it. */
export const TRACK = { height: 0.026, depth: 0.034 };
export const CLIP = { long: 0.05, tall: 0.008, deep: 0.05 };
export const CLIP_SPACING = 0.8;

export interface RailGeometry {
  /** Rods (and finials, cradles) of a wall rail, or the tracks of a ceiling korniş. */
  rods: BufferGeometry;
  /** Wall brackets, or ceiling clips. */
  brackets: BufferGeometry;
  /** Number of layers built. */
  layers: number;
  bracketCount: number;
}

/** A rail drawn with the layered path: two or three layers. */
export const isLayeredRail = (rail: Pick<CurtainRail, 'layers'>): boolean => effectiveLayers(rail).length >= 2;

type WallLike = Pick<WallSegment, 'start' | 'dir' | 'inwardNormal'>;

const place = (geometry: BufferGeometry, position: Vector3, euler: Euler): BufferGeometry => {
  geometry.applyMatrix4(new Matrix4().compose(position, new Quaternion().setFromEuler(euler), new Vector3(1, 1, 1)));
  return geometry;
};

/** Bracket positions along the wall: end brackets `inset` in from the ends, evenly spread. */
export function bracketAlongs(rail: Pick<CurtainRail, 'offset' | 'length'>): number[] {
  const count = Math.max(2, Math.ceil(rail.length / WALL_BRACKET_SPACING) + 1);
  const inset = Math.min(0.1, rail.length / 4);
  return Array.from({ length: count }, (_, i) => rail.offset + inset + ((rail.length - 2 * inset) * i) / (count - 1));
}

/** The geometry of a layered wall rail at rod height `rod`; null for a rail with fewer than two layers. */
export function layeredWallRailGeometry(rail: CurtainRail, wall: WallLike, rod: number): RailGeometry | null {
  const n = effectiveLayers(rail).length;
  if (n < 2) return null;
  const angle = Math.atan2(-wall.dir[1], wall.dir[0]);
  const at = (a: number, out: number, y = rod): Vector3 =>
    new Vector3(wall.start[0] + wall.dir[0] * a + wall.inwardNormal[0] * out, y, wall.start[1] + wall.dir[1] * a + wall.inwardNormal[1] * out);
  const along = rail.offset + rail.length / 2;
  const rods: BufferGeometry[] = [];
  const brackets: BufferGeometry[] = [];
  const alongs = bracketAlongs(rail);
  const front = railLayerStandoff(rail, n - 1);
  for (let k = 0; k < n; k++) {
    const out = railLayerStandoff(rail, k);
    rods.push(place(new CylinderGeometry(ROD_RADIUS, ROD_RADIUS, rail.length, 12), at(along, out), new Euler(0, angle, Math.PI / 2)));
    for (const a of [rail.offset, rail.offset + rail.length])
      rods.push(place(new SphereGeometry(FINIAL_RADIUS, 12, 8), at(a, out), new Euler()));
    // A cradle ring around the rod at every bracket (its axis is the rod's).
    for (const a of alongs) rods.push(place(new TorusGeometry(CRADLE.radius, CRADLE.tube, 6, 12), at(a, out), new Euler(0, angle + Math.PI / 2, 0)));
  }
  for (const a of alongs)
    brackets.push(place(new BoxGeometry(WALL_BRACKET.wide, WALL_BRACKET.tall, front), at(a, front / 2), new Euler(0, angle, 0)));
  return { rods: mergeGeometries(rods)!, brackets: mergeGeometries(brackets)!, layers: n, bracketCount: alongs.length };
}

/** Clip positions along the wall of a ceiling korniş (inset 0.04 m at both ends). */
export function clipAlongs(rail: Pick<CurtainRail, 'offset' | 'length'>): number[] {
  const count = Math.max(2, Math.round(rail.length / CLIP_SPACING) + 1);
  return Array.from({ length: count }, (_, i) => rail.offset + 0.04 + ((rail.length - 0.08) * i) / (count - 1));
}

/** The geometry of a layered ceiling korniş whose top (the ceiling under it) is `top`; null for fewer than two layers. */
export function layeredKornisGeometry(rail: CurtainRail, wall: WallLike, top: number): RailGeometry | null {
  const n = effectiveLayers(rail).length;
  if (n < 2) return null;
  const angle = Math.atan2(-wall.dir[1], wall.dir[0]);
  const at = (a: number, out: number, y: number): Vector3 =>
    new Vector3(wall.start[0] + wall.dir[0] * a + wall.inwardNormal[0] * out, y, wall.start[1] + wall.dir[1] * a + wall.inwardNormal[1] * out);
  const tracks: BufferGeometry[] = [];
  const clips: BufferGeometry[] = [];
  for (let k = 0; k < n; k++)
    tracks.push(place(new BoxGeometry(rail.length, TRACK.height, TRACK.depth), at(rail.offset + rail.length / 2, railLayerStandoff(rail, k), top - CLIP.tall - TRACK.height / 2), new Euler(0, angle, 0)));
  const pitch = CURTAIN_LAYER_PITCH[railMount(rail)];
  const deep = CLIP.deep + (n - 1) * pitch;
  // The clip spans from the back track to the front one: centred between them.
  const mid = railLayerStandoff(rail, 0) + ((n - 1) * pitch) / 2;
  const alongs = clipAlongs(rail);
  for (const a of alongs) clips.push(place(new BoxGeometry(CLIP.long, CLIP.tall, deep), at(a, mid, top - CLIP.tall / 2), new Euler(0, angle, 0)));
  return { rods: mergeGeometries(tracks)!, brackets: mergeGeometries(clips)!, layers: n, bracketCount: alongs.length };
}
