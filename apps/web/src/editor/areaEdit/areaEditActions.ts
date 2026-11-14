import {
  addStep,
  createDragContext,
  createWallIndex,
  releaseDrag,
  releaseResult,
  type DragMissing,
  type DragResult,
  type EditableArea,
  type Handle,
  type HandleSpec,
  type ReleaseResult,
} from '@keyif/scene-engine';
import type { Vec2 } from '@keyif/scene-schema';
import { useAreaHighlight } from '../areaHighlight.store';
import { useAreaEdit } from '../areaEdit.store';
import { applyStepResult, LIST_CAPS, removeGroup, removeRow, rowsByParsed, type AreaKind } from '../sheets/areaListDraft';
import { areaOf, convertArea, kindOf, replaceAreaRow, vertexOps, type ConvertOp } from './areaEditDraft';

/**
 * The commands of the plan editor (toolbar buttons, keyboard nudges, the end of a drag). Each one reads the store, runs the
 * pure engine model once and commits ONE history entry; none runs inside a pointer-move handler.
 */
const store = () => useAreaEdit.getState();

/** Selects a zone in the plan and in the list (both read the same highlight store). */
export function selectArea(sel: { kind: AreaKind; id: string } | null): void {
  store().select(sel);
  useAreaHighlight.getState().select(sel ? sel.id : null);
}

/** The end of a gesture / command: keep (and flag issues), revert with a notice, or do nothing. */
export function finishRelease(rel: ReleaseResult, kind: AreaKind, areaId: string, key: string | null): boolean {
  const s = store();
  if (!rel.ok) {
    s.setNotice({ code: rel.issue.code, message: rel.issue.message, areaId });
    return false;
  }
  if (!rel.changed) return false;
  s.commit((d) => replaceAreaRow(d, kind, areaId, rel.area), key);
  store().setIssues(rel.issues);
  return true;
}

/** A vertex / hole command result (delete, insert, add hole): the same release path. */
export function finishResult(r: DragResult | DragMissing, kind: AreaKind, areaId: string, key: string | null): boolean {
  const room = store().draftRoom;
  if (!room) return false;
  return finishRelease(releaseResult(room, kind, areaId, r), kind, areaId, key);
}

/** Spec §8: 1 cm, Alt 5 cm (the grid), Shift 10 cm. */
const cmStep = (m: { shift: boolean; alt: boolean }) => (m.shift ? 0.1 : m.alt ? 0.05 : 0.01);
const onLattice = (v: number) => Math.round(v * 100) / 100;

/**
 * Arrow-key nudge of a handle: 1 cm (5 cm with Shift). A rect / polygon handle moves in the arrow's direction; a step-line end
 * moves ALONG its wall (spec §1.3a), Right / Up toward the wall's end. Repeated nudges of one handle are one undo entry.
 */
export function nudgeHandle(kind: AreaKind, areaId: string, spec: HandleSpec, arrow: 'ArrowLeft' | 'ArrowRight' | 'ArrowUp' | 'ArrowDown', mods: { shift: boolean; alt: boolean }, labelBefore: string): boolean {
  const room = store().draftRoom;
  if (!room) return false;
  const handle = spec.handle;
  if (handle.type === 'newVertex' || handle.type === 'body' || handle.type === 'line') return false;
  const ctx = createDragContext(room, kind, areaId);
  if (!ctx) return false;
  const step = cmStep(mods);
  let delta: Vec2 = arrow === 'ArrowLeft' ? [-step, 0] : arrow === 'ArrowRight' ? [step, 0] : arrow === 'ArrowUp' ? [0, -step] : [0, step];
  if (handle.type === 'end') {
    const walls = createWallIndex(room).walls;
    let host = walls[0];
    let best = Infinity;
    for (const w of walls) {
      const t = Math.max(0, Math.min(1, ((spec.point[0] - w.a[0]) * w.dir[0] + (spec.point[1] - w.a[1]) * w.dir[1]) / (w.len || 1)));
      const d = Math.hypot(spec.point[0] - (w.a[0] + w.dir[0] * w.len * t), spec.point[1] - (w.a[1] + w.dir[1] * w.len * t));
      if (d < best) {
        best = d;
        host = w;
      }
    }
    if (!host) return false;
    const sign = arrow === 'ArrowRight' || arrow === 'ArrowDown' ? 1 : -1;
    delta = [host.dir[0] * step * sign, host.dir[1] * step * sign];
  }
  // The first nudge lands on the cm lattice: the handle's point is rounded before the step is added.
  const target: Vec2 = [onLattice(onLattice(spec.point[0]) + delta[0]), onLattice(onLattice(spec.point[1]) + delta[1])];
  const rel = releaseDrag(room, kind, areaId, handle, target, { snap: false, context: ctx });
  const changed = finishRelease(rel, kind, areaId, `nudge:${areaId}:${handleKey(handle)}`);
  if (changed) store().setPendingAnnounce({ key: handleKey(handle), before: labelBefore });
  return changed;
}

export function handleKey(h: Handle): string {
  switch (h.type) {
    case 'corner':
    case 'edge':
      return `${h.type}:${h.index}`;
    case 'vertex':
      return `vertex:${h.hole ?? 'o'}:${h.index}`;
    case 'newVertex':
      return `new:${h.hole ?? 'o'}:${h.edge}`;
    case 'end':
      return `end:${h.line}:${h.end}`;
    case 'line':
      return `line:${h.line}`;
    case 'body':
      return 'body';
  }
}

export function deleteSelectedVertex(): boolean {
  const { draftRoom, selected, vertex } = store();
  if (!draftRoom || !selected || !vertex) return false;
  const r = vertexOps.deleteAreaVertex(draftRoom, selected.kind, selected.id, vertex.index, vertex.hole);
  const ok = finishResult(r, selected.kind, selected.id, null);
  if (ok) store().setVertex(null);
  return ok;
}

/** Inserts a vertex at the midpoint of the edge after the selected vertex (or the longest outer edge). */
export function addVertexCommand(): boolean {
  const { draftRoom, selected, vertex } = store();
  if (!draftRoom || !selected) return false;
  const area = areaOf(draftRoom, selected.kind, selected.id);
  if (!area?.polygon) return false;
  let edge = vertex ? vertex.index : 0;
  const ring = vertex?.hole !== undefined ? area.holes?.[vertex.hole] ?? area.polygon : area.polygon;
  if (!vertex) {
    let longest = -1;
    ring.forEach((p, i) => {
      const q = ring[(i + 1) % ring.length]!;
      const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
      if (len > longest) {
        longest = len;
        edge = i;
      }
    });
  }
  const r = vertexOps.insertVertexAtMidpoint(draftRoom, selected.kind, selected.id, edge, vertex?.hole);
  return finishResult(r, selected.kind, selected.id, null);
}

export function addHoleCommand(): boolean {
  const { draftRoom, selected } = store();
  if (!draftRoom || !selected) return false;
  // LV-8b: ceiling rings only when the API gate is on (the toolbar hides the button; the command checks too).
  if (selected.kind === 'ceiling' && !store().ceilingHoles) return false;
  return finishResult(vertexOps.addHole(draftRoom, selected.kind, selected.id), selected.kind, selected.id, null);
}

export function deleteAreaCommand(): void {
  const { selected, draftRoom } = store();
  if (!selected) return;
  const groupId = draftRoom ? areaOf(draftRoom, selected.kind, selected.id)?.groupId : undefined;
  // A member of a group goes with its whole group (as the list's group delete does), so no orphan groupId is left; one undo restores it.
  store().commit((d) => (groupId !== undefined ? removeGroup(d, selected.kind, groupId) : removeRow(d, selected.kind, selected.id)));
  selectArea(null);
}

/**
 * A conversion button. A conversion that would drop a group or a FULL transition first asks (the warning names which), then
 * `confirmed` runs it. `edge` picks the defining edge of a rect -> split when several qualify.
 */
export function convertCommand(op: ConvertOp, opts: { areaId?: string; edge?: number; confirmed?: boolean } = {}): boolean {
  const { draftRoom, selected } = store();
  const id = opts.areaId ?? selected?.id;
  if (!draftRoom || !id) return false;
  const kind = kindOf(draftRoom, id);
  const area = kind ? areaOf(draftRoom, kind, id) : undefined;
  if (!kind || !area) return false;
  const r = convertArea(op, draftRoom, area, opts.edge);
  if (!r.ok) {
    store().setNotice({ code: r.code, message: r.message, areaId: id });
    return false;
  }
  const warnings: ('group' | 'full')[] = [...(r.detachedFromGroup ? (['group'] as const) : []), ...(r.droppedTransition ? (['full'] as const) : [])];
  if (warnings.length > 0 && !opts.confirmed) {
    store().setPendingConvert({ areaId: id, kind, op, ...(opts.edge !== undefined ? { edge: opts.edge } : {}), warnings });
    return false;
  }
  store().commit((d) => replaceAreaRow(d, kind, id, r.area as EditableArea));
  return true;
}

/** The rect -> split edge choice: the engine names the candidate edges. */
export function splitEdgeChoices(areaId: string): number[] | null {
  const { draftRoom } = store();
  if (!draftRoom) return null;
  const kind = kindOf(draftRoom, areaId);
  const area = kind ? areaOf(draftRoom, kind, areaId) : undefined;
  if (!area) return null;
  const r = convertArea('toSplit', draftRoom, area);
  return !r.ok && r.edges ? r.edges : null;
}

/** "Basamak ekle": the side was tapped; `addStep` of the engine (the 8a path) builds the new list, or the code text stays under the toolbar. */
export function applyAddStep(side: 1 | -1): boolean {
  const { draftRoom, parsed, addStep: draft } = store();
  if (!draftRoom || !parsed || !draft?.a || !draft.b) return false;
  const rise = draft.kind === 'raised' ? 0.15 : 0.1;
  const result = addStep(draftRoom, draft.kind, { a: draft.a, b: draft.b, side, rise }, undefined, LIST_CAPS);
  if (!result.ok) {
    store().setAddStep({ ...draft, error: { code: result.code, message: result.message, ...(result.otherAreaId ? { areaId: result.otherAreaId } : {}) } });
    return false;
  }
  const rows = draft.kind === 'raised' ? parsed.raisedRows : parsed.ceilingRows;
  const areas = draft.kind === 'raised' ? parsed.raised : parsed.ceiling;
  store().commit((d) => applyStepResult(d, draft.kind, rowsByParsed(rows, areas), result));
  store().setAddStep(null);
  const added = result.added[0];
  if (added) selectArea({ kind: draft.kind, id: added });
  return true;
}
