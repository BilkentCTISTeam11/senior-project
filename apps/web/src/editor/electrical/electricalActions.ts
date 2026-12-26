import {
  electricalKind, electricalSaveIssue, electricalStepFinding, middleOfFreeStretch, moveAlongWall, storedLength, withoutEmptyElectrical, type ElectricalKind,
} from '@keyif/scene-engine';
import type { Electrical, ElectricalPoint, ElectricalWallRef, RoomDocument, SceneDocument } from '@keyif/scene-schema';
import { useEditorStore } from '../editor.store';
import { electricalUi, useElectricalEdit, type ElectricalRefusal, type ElectricalSource } from './electrical.store';

/**
 * PRO-V2-12 §7: the steps of the panel. Each one is a single `commit()`, so a single step of undo, or a refusal that leaves the scene as it was.
 */
const EMPTY: Electrical = { points: [], controls: [] };

/** The room and the scene, when they may be changed here now. */
function open(): { room: RoomDocument; scene: SceneDocument } | null {
  const { room, scene, electricalPlanEnabled, readOnly, presenting, aiPhase } = useEditorStore.getState();
  return room && scene && electricalPlanEnabled && !readOnly && !presenting && aiPhase === 'idle' ? { room, scene } : null;
}

function write(change: (electrical: Electrical) => Electrical): ElectricalRefusal | null {
  const now = open();
  if (!now) return 'LOCKED';
  const next = withoutEmptyElectrical({ ...now.scene, electrical: change(now.scene.electrical ?? EMPTY) });
  const issue = electricalSaveIssue(now.scene, next);
  if (issue) return issue.code;
  useEditorStore.getState().commit(() => next);
  return null;
}

/** A short id that no point has and no group or light still names. */
function newId({ points, controls, notLights = [] }: Electrical): string {
  const taken = new Set([...points.map((p) => p.id), ...controls.flatMap((c) => [c.id, ...c.switches, ...c.lights]), ...notLights]);
  for (;;) {
    const id = Array.from({ length: 8 }, () => Math.floor(Math.random() * 36).toString(36)).join('');
    if (!taken.has(id) && !taken.has(`pt:${id}`)) return id;
  }
}

/** Adds a point at the default height of its kind and chooses it. */
export function addPoint(kind: ElectricalKind, at: Pick<ElectricalPoint, 'on' | 'along'>): ElectricalRefusal | null {
  const now = open();
  if (!now) return 'LOCKED';
  const point: ElectricalPoint = { id: newId(now.scene.electrical ?? EMPTY), kind, on: at.on, along: storedLength(at.along), height: electricalKind(kind)!.height };
  const refusal = electricalStepFinding(now.room, now.scene, point, null) ?? write((e) => ({ ...e, points: [...e.points, point] }));
  if (refusal) return refusal;
  electricalUi.cancel();
  selectPoint(point.id);
  return null;
}

export function addToWall(kind: ElectricalKind, on: ElectricalWallRef): ElectricalRefusal | null {
  const now = open();
  if (!now) return 'LOCKED';
  const along = middleOfFreeStretch(now.room, now.scene, now.scene.electrical?.points ?? [], on, electricalKind(kind)!.height);
  return along === null ? 'NO_FREE_PLACE' : addPoint(kind, { on, along });
}

/** Changes one point. The place is asked only when the change is about the place. */
export function changePoint(id: string, change: Partial<Omit<ElectricalPoint, 'id' | 'existing'>>): ElectricalRefusal | null {
  const now = open(), before = now?.scene.electrical?.points.find((p) => p.id === id);
  if (!now || !before) return 'LOCKED';
  const next = { ...before, ...change };
  // A distance from the other end comes out of a subtraction.
  if (change.along !== undefined) next.along = storedLength(change.along);
  if (change.height !== undefined) next.height = storedLength(change.height);
  if (JSON.stringify(next) === JSON.stringify(before)) return null;
  const moves = 'on' in change || 'along' in change || 'height' in change;
  return (moves ? electricalStepFinding(now.room, now.scene, next, before) : null) ?? write((e) => ({ ...e, points: e.points.map((p) => (p.id === id ? next : p)) }));
}

/** Moves a point along its wall, by the stored direction; it stops at the ends. */
export function nudgePoint(id: string, by: number): ElectricalRefusal | null {
  const now = open(), point = now?.scene.electrical?.points.find((p) => p.id === id);
  return now && point ? changePoint(id, { along: moveAlongWall(now.room, now.scene, point, by).along }) : 'LOCKED';
}

/** Puts a point on another wall, in the middle of its longest free stretch. */
export function moveToWall(id: string, on: ElectricalWallRef): ElectricalRefusal | null {
  const now = open(), point = now?.scene.electrical?.points.find((p) => p.id === id);
  if (!now || !point) return 'LOCKED';
  const along = middleOfFreeStretch(now.room, now.scene, now.scene.electrical!.points.filter((p) => p.id !== id), on, point.height);
  return along === null ? 'NO_FREE_PLACE' : changePoint(id, { on, along });
}

export function setExisting(id: string, existing: boolean): ElectricalRefusal | null {
  return write((e) => ({ ...e, points: e.points.map((p) => {
    if (p.id !== id) return p;
    const { existing: _was, ...rest } = p;
    return existing ? { ...rest, existing } : rest;
  }) }));
}

/** Deletes a point and takes it out of its groups; `name` stands in the message with "Geri al". */
export function deletePoint(id: string, name: string, from: ElectricalSource): ElectricalRefusal | null {
  const refusal = write((e) => ({
    ...e,
    points: e.points.filter((p) => p.id !== id),
    controls: e.controls.map((c) => ({ ...c, switches: c.switches.filter((s) => s !== id), lights: c.lights.filter((l) => l !== `pt:${id}`) })),
  }));
  if (refusal) return refusal;
  useElectricalEdit.setState((s) => ({ selectedId: s.selectedId === id ? null : s.selectedId, choices: [], refused: null, deleted: { scene: useEditorStore.getState().scene!, from, name } }));
  return null;
}

/** Undoes the deletion while nothing else has been done since. */
export function undoDelete(): boolean {
  const { deleted } = useElectricalEdit.getState();
  useElectricalEdit.setState({ deleted: null });
  if (!open() || !deleted || deleted.scene !== useEditorStore.getState().scene) return false;
  useEditorStore.getState().undo();
  return true;
}

/** One thing is chosen at a time: a product, a wall or a point. */
export function selectPoint(id: string | null): void {
  if (id !== null) useEditorStore.getState().select(null);
  electricalUi.select(id);
}
