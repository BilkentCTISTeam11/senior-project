/**
 * Task 58-C: the pointer handlers of a selectable shell element (door/window, room wall, floor, structure). Plain
 * functions over the store, so the gating is unit-tested with fake ThreeEvents (as surfacePickGuards does).
 */
import { useEditorStore } from '../editor.store';
import { sameShell, shellClickAllowed, shellHoverAllowed, type ShellSelection } from '../shellSelection';
import { takeClick } from './clickGesture';

/** The subset of a ThreeEvent these handlers read. */
export interface ShellPointerEvent {
  eventObject: unknown;
  intersections: { eventObject: unknown }[];
  stopPropagation: () => void;
  pointerType?: string;
  nativeEvent?: object;
  button?: number;
  altKey?: boolean;
  clientX: number;
  clientY: number;
}

/** S4: only the nearest hit acts, so an item or scan in front, or an opening in its wall, always wins. */
export const frontmost = (e: ShellPointerEvent): boolean => e.intersections[0]?.eventObject === e.eventObject;

const pointerTypeOf = (e: ShellPointerEvent) =>
  e.pointerType ?? (e.nativeEvent as { pointerType?: string } | undefined)?.pointerType;

export interface ShellHandlerOptions {
  /** B1: false while the element must not react (its wall faded below half opacity). */
  enabled?: () => boolean;
  /** Runs after a click selected the element (the wall sheet's highlight flash). */
  onSelect?: (e: ShellPointerEvent) => void;
}

export function shellHandlers(target: ShellSelection, options: ShellHandlerOptions = {}) {
  const hover = (e: ShellPointerEvent) => {
    const s = useEditorStore.getState();
    const mine = sameShell(s.hoveredShell, target);
    if (
      pointerTypeOf(e) !== 'mouse' ||
      !frontmost(e) ||
      !shellHoverAllowed(s) ||
      options.enabled?.() === false
    ) {
      if (mine) s.setHoveredShell(null);
      return;
    }
    e.stopPropagation();
    if (!mine) s.setHoveredShell(target);
  };
  return {
    onPointerOver: hover,
    onPointerMove: hover,
    onPointerOut: () => {
      const s = useEditorStore.getState();
      if (sameShell(s.hoveredShell, target)) s.setHoveredShell(null);
    },
    onClick: (e: ShellPointerEvent) => {
      const s = useEditorStore.getState();
      if (!shellClickAllowed(s) || (e.button ?? 0) !== 0 || e.altKey) return;
      if (!frontmost(e) || options.enabled?.() === false) return;
      // B2: a press that moved, lasted long or used two fingers was an orbit/pan, never a pick.
      if (!takeClick(e)) return;
      e.stopPropagation();
      s.selectShell(target);
      options.onSelect?.(e);
    },
  };
}
