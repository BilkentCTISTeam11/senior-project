import { type ShellSelection } from '../shellSelection';

export interface ArcVisibilityInput {
  /** The shell element under the mouse (58-C). */
  hoveredShell: ShellSelection | null;
  /** The selected shell element (58-C). */
  selectedShell: ShellSelection | null;
  /** The opening whose card is active in the "Kapı & pencere" sheet. */
  activeOpeningId: string | null;
  /** The opening being placed or dragged. */
  draftOpeningId: string | null;
}

const isOpening = (shell: ShellSelection | null, id: string) =>
  shell?.kind === 'opening' && shell.id === id;

/**
 * Task 58-B: a door's swing arc is drawn only while it is relevant — hovered, selected, the active card or the draft
 * being placed — instead of on the floor all the time. Pure, so the leaf component subscribes with a boolean selector.
 */
export function arcVisible(openingId: string, state: ArcVisibilityInput): boolean {
  return (
    state.activeOpeningId === openingId ||
    state.draftOpeningId === openingId ||
    isOpening(state.selectedShell, openingId) ||
    isOpening(state.hoveredShell, openingId)
  );
}
