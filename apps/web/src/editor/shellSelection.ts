/**
 * Task 58-C: the canvas selection of the room shell (a door/window, a room wall, the floor, a column or interior
 * wall) and the pure rules around it, kept out of the store so each rule is unit-tested once.
 */
import { type RoomDocument } from '@keyif/scene-schema';
import { type CameraMode, type Sheet, type WallTarget } from './editor.store';

export type ShellSelection =
  | { kind: 'opening'; id: string }
  | { kind: 'wall'; index: number }
  | { kind: 'floor' }
  /** Addendum D: the ceiling, its dropped-ceiling areas and its frame (one surface, one material). */
  | { kind: 'ceiling' }
  | { kind: 'structure'; id: string };

export const sameShell = (a: ShellSelection | null | undefined, b: ShellSelection | null | undefined): boolean => {
  if (!a || !b || a.kind !== b.kind) return !a && !b;
  if (a.kind === 'opening' || a.kind === 'structure') return a.id === (b as typeof a).id;
  if (a.kind === 'wall') return a.index === (b as typeof a).index;
  return true;
};

export interface SelectionFields {
  selectedId: string | null;
  selectedCapturedId: string | null;
  selectedShell: ShellSelection | null;
}

/**
 * B3: the one way the canvas selection changes. Whatever is selected, the other two are cleared, so at most one of
 * `selectedId`, `selectedCapturedId` and `selectedShell` is ever set. `null` clears all three.
 */
export function selectionPatch(
  selection: { item: string | null } | { captured: string | null } | { shell: ShellSelection | null } | null,
): SelectionFields {
  return {
    selectedId: selection && 'item' in selection ? selection.item : null,
    selectedCapturedId: selection && 'captured' in selection ? selection.captured : null,
    selectedShell: selection && 'shell' in selection ? selection.shell : null,
  };
}

export interface ShellTargets {
  wallTarget?: WallTarget;
  activeOpeningId?: string | null;
  activeStructureId?: string | null;
}

/**
 * B3: what an open sheet points at for a shell selection: the wall sheet's target, the active door/window card or the
 * active structure card. Only the fields of `sheet` are returned, so other panels keep their own state.
 */
export function shellTargets(sheet: Sheet, selection: ShellSelection | null): ShellTargets {
  if (sheet === 'wall') {
    if (selection?.kind === 'wall') return { wallTarget: selection.index };
    if (selection?.kind === 'structure') return { wallTarget: `structure:${selection.id}` };
    if (selection?.kind === 'ceiling') return { wallTarget: 'ceiling' };
    return {};
  }
  if (sheet === 'openings') return { activeOpeningId: selection?.kind === 'opening' ? selection.id : null };
  if (sheet === 'structures')
    return { activeStructureId: selection?.kind === 'structure' ? selection.id : null };
  return {};
}

/** S9: a shell selection that no longer exists in the room (removed opening, wall index out of range) is dropped. */
export function pruneShell(room: RoomDocument | null, selection: ShellSelection | null): ShellSelection | null {
  if (!selection || !room) return null;
  switch (selection.kind) {
    case 'floor':
    case 'ceiling':
      return selection;
    case 'wall':
      return selection.index >= 0 && selection.index < room.floorPolygon.length ? selection : null;
    case 'opening':
      return [...room.openings, ...(room.structureOpenings ?? [])].some((o) => o.id === selection.id)
        ? selection
        : null;
    case 'structure':
      return room.structures?.some((s) => s.id === selection.id) ? selection : null;
  }
}

/** The editor modes where the room shell can be hovered or picked at all. */
const shellModeEditable = (mode: CameraMode) => mode !== 'WALKTHROUGH' && mode !== 'FLOOR_PLAN';

/**
 * 61-G (owner, reverses 58's "the sheet only moves an existing selection"): what a pick in a Customise sheet (a wall /
 * Tavan / structure chip, a door/window or structure card, the floor sheet) selects in 3D. The same element a canvas
 * click would select, wherever the shell can be selected at all (editable, not the plan or the tour), and only when it
 * exists in the room (`pruneShell`), else null (the caller then leaves the selection alone).
 */
export function sheetPickSelection(
  s: { readOnly: boolean; cameraMode: CameraMode; room: RoomDocument | null; draftOpeningId?: string | null },
  selection: ShellSelection,
): ShellSelection | null {
  if (s.readOnly || !shellModeEditable(s.cameraMode)) return null;
  // An unsaved draft door/window is in `room.openings` but the canvas never selects it (RoomShell skips the draft).
  if (selection.kind === 'opening' && selection.id === s.draftOpeningId) return null;
  return pruneShell(s.room, selection);
}

export interface ShellGateState {
  readOnly: boolean;
  cameraMode: CameraMode;
  orbiting: boolean;
  dragging: boolean;
  wallPick: boolean;
  surfacePick: unknown;
  /** CV2-12c-2: a wall is being picked for a new item. */
  placementPick?: unknown;
}

/** S4: hover is shown only while the editor is editable and nothing is turning, dragging or picking. */
export function shellHoverAllowed(s: ShellGateState): boolean {
  return (
    !s.readOnly && shellModeEditable(s.cameraMode) && !s.orbiting && !s.dragging && !s.wallPick && !s.surfacePick && !s.placementPick
  );
}

/** A click selects a shell element under the same conditions, except the camera turn (a click never orbits). */
export function shellClickAllowed(s: Omit<ShellGateState, 'orbiting'>): boolean {
  return !s.readOnly && shellModeEditable(s.cameraMode) && !s.dragging && !s.wallPick && !s.surfacePick && !s.placementPick;
}

/** S10: when a floating selection toolbar (item or shell) may show. */
export function selectionToolbarVisible(
  s: {
    sheet: Sheet;
    sheetSnap?: string;
    wallPick: boolean;
    surfacePick: unknown;
    cameraMode: CameraMode;
  },
  wide: boolean = typeof window !== 'undefined' && window.matchMedia?.('(min-width: 768px)').matches === true,
): boolean {
  // Owner (test 60.4): on a phone a catalogue add leaves the sheet at small, and the new product must still be
  // movable, turnable and removable from its toolbar without closing the catalogue first.
  const sheetAllows = !s.sheet || (!wide && s.sheet === 'catalog' && s.sheetSnap === 'small');
  return sheetAllows && !s.wallPick && !s.surfacePick && s.cameraMode !== 'WALKTHROUGH';
}

/** The visible name of a shell element ("Kapı 2", "Duvar 3", "Zemin", "Tavan", "İç duvar 1"), also used to announce it. */
export function shellLabel(t: (key: string, options?: Record<string, unknown>) => string, room: RoomDocument | null, selection: ShellSelection): string {
  switch (selection.kind) {
    case 'floor':
      return t('editor.shell.floor');
    case 'ceiling':
      return t('editor.shell.ceiling');
    case 'wall':
      return t('editor.wallN', { n: selection.index + 1 });
    case 'structure': {
      const structures = room?.structures ?? [];
      const s = structures.find((x) => x.id === selection.id);
      if (!s) return '';
      const n = structures.filter((x) => x.kind === s.kind).indexOf(s) + 1;
      return t(s.kind === 'COLUMN' ? 'editor.structures.columnN' : 'editor.structures.wallN', { n });
    }
    case 'opening': {
      const all = room ? [...room.openings, ...(room.structureOpenings ?? [])] : [];
      const o = all.find((x) => x.id === selection.id);
      if (!o) return '';
      const n = all.filter((x) => x.type === o.type).indexOf(o) + 1;
      return `${t(`editor.openingTypes.${o.type}`)} ${n}`;
    }
  }
}
