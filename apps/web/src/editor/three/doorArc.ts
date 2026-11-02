/**
 * Task 58-C's canvas selection of the room shell. Declared here until the store owns it (58-C); the arc selector only
 * needs to know whether an opening is the one meant.
 */
export type ShellSelection =
  | { kind: 'opening'; id: string }
  | { kind: 'wall'; index: number }
  | { kind: 'floor' }
  | { kind: 'structure'; id: string };

export interface ArcVisibilityInput {
  /** The shell element under the pointer (58-C; absent until then). */
  hoveredShell?: ShellSelection | null;
  /** The selected shell element (58-C; absent until then). */
  selectedShell?: ShellSelection | null;
  /** The opening whose card is active in the "Kapı & pencere" sheet. */
  activeOpeningId: string | null;
  /** The opening being placed or dragged. */
  draftOpeningId: string | null;
}

const isOpening = (shell: ShellSelection | null | undefined, id: string) =>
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
