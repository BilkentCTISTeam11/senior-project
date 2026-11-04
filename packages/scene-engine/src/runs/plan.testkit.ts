/** Test-only (CV3-05a): run a kitchen plan on the frozen Renoda line and read it back in wall coordinates. */
import type { RoomDocument, RoomOpening, SceneDocument } from '@keyif/scene-schema';
import { validateScene } from '../validation';
import type { ProductDims } from '../validation';
import { CATALOG, lineDims } from './parts.testkit';
import { planKitchen, sceneWithPlan, type KitchenPlan, type KitchenPlanOptions, type KitchenPlanRefusal, type KitchenPlanRequest } from './plan';
import { resolveWall } from '../wallIds';
import { emptyScene } from '@keyif/scene-schema';

export const LINE_ID = 'renoda';

export const window = (id: string, wallIndex: number, offset: number, width: number, sillHeight: number, height = 1.2): RoomOpening => ({
  id, wallIndex, type: 'WINDOW', offset, width, sillHeight, height, swing: 'NONE',
});
export const door = (id: string, wallIndex: number, offset: number, width = 0.8): RoomOpening => ({
  id, wallIndex, type: 'DOOR', offset, width, sillHeight: 0, height: 2.0, swing: 'INWARD_LEFT',
});

export const request = (extra: Partial<KitchenPlanRequest> & Pick<KitchenPlanRequest, 'picks'>): KitchenPlanRequest => ({
  lineId: LINE_ID, fridge: { kind: 'SOLO', width: 0.7 }, ...extra,
});

export const sceneFor = (room: RoomDocument, items: SceneDocument['items'] = []): SceneDocument => ({ ...emptyScene('room'), items, kitchenRuns: [] });

export function plan(room: RoomDocument, req: KitchenPlanRequest, scene = sceneFor(room), options: KitchenPlanOptions = {}): KitchenPlan | KitchenPlanRefusal {
  return planKitchen(room, scene, CATALOG, req, { dims: lineDims, ...options });
}

export function ok(result: KitchenPlan | KitchenPlanRefusal): KitchenPlan {
  if ('refused' in result) throw new Error(`refused: ${JSON.stringify(result)}`);
  return result;
}

const SHORT: Record<string, string> = {
  baseFill: '', sinkBase: 'sink ', drawerBase: 'drawer ', baseFiller: 'F', tallFiller: 'F', cornerL: 'L', cornerBlind: 'B', wallFill: '', wallFiller: 'F',
  wallCorner: 'WC', fridgeTall: 'fridge ', ovenTall: 'oven ', tall: 'tall ', endPanel: 'panel',
};
const cm = (m: number) => Math.round(m * 1000) / 1000;

/** The members of the runs on wall `wallId` of `kind`, in wall `u`, as `label [u0, u1]` (hinge in brackets). */
export function onWall(room: RoomDocument, p: KitchenPlan, wallId: string, kind: 'BASE' | 'WALL'): string[] {
  const out: { u0: number; text: string }[] = [];
  for (const r of p.runs) {
    if (r.kind !== kind || !('wallId' in r.wall) || r.wall.wallId !== wallId) continue;
    const L = resolveWall(room, r.wall)!.segment.length;
    for (const m of p.members.filter((x) => x.runId === r.id)) {
      const w = m.config.width;
      const [u0, u1] = r.fixedEnd === 'START' ? [r.inset + m.runOffset, r.inset + m.runOffset + w] : [L - r.inset - m.runOffset - w, L - r.inset - m.runOffset];
      const label = m.role === 'endPanel' ? 'panel' : `${SHORT[m.role]}${m.role === 'cornerL' || m.role === 'cornerBlind' || m.role === 'wallCorner' ? Math.round(w * 100) : Math.round(w * 100)}`;
      const hinge = m.config.options.hinge !== undefined && m.config.width <= 0.6 + 1e-9 && m.role !== 'fridgeTall' ? `(${m.config.options.hinge})` : '';
      out.push({ u0, text: `${label}${hinge} [${cm(u0)}, ${cm(u1)}]` });
    }
  }
  return out.sort((a, b) => a.u0 - b.u0).map((x) => x.text);
}

export const runOn = (p: KitchenPlan, wallId: string, kind: 'BASE' | 'WALL') =>
  p.runs.filter((r) => r.kind === kind && 'wallId' in r.wall && r.wall.wallId === wallId);

/** `validateScene` of the planned scene: every issue as `CODE:SEVERITY`. */
export function issuesOf(room: RoomDocument, p: KitchenPlan, scene = sceneFor(room), dims: ReadonlyMap<string, ProductDims> = lineDims) {
  const next = sceneWithPlan(room, scene, p.runs, p.members, CATALOG, dims);
  return validateScene(room, next, dims, { skipWalkway: true, templates: CATALOG }).issues;
}
