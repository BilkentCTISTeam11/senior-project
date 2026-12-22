/**
 * CV3-09s §3.7 (owner Q1, PROVISIONAL policy `closedFronts`): which shelf cells behind a closed front the view exposes now, for the
 * host pick. The open state is view state (`storageView.store`, I1): the editor store never reads it, this file hands it the
 * answer (`setShelfExposure`) and asks an open pick to re-list its cells when a front opens or closes. The policy itself
 * (`shelfCellOffered`) decides what an exposed or unexposed cell means.
 */
import type { MotionGroup, ShelfCell } from '@keyif/scene-engine';
import type { PlacedItem } from '@keyif/scene-schema';
import { setShelfExposure, useEditorStore } from './editor.store';
import { type StorageOpenEntry, useStorageView } from './storageView.store';

/**
 * Is `cell` of an item exposed? Sliding panels: its bay is the exposed one. A clear-glass front: always (§3.7, it reads as open).
 * A door: one of the hinged groups that uncover its zone is open.
 */
export function shelfCellExposed(
  cell: Pick<ShelfCell, 'zone' | 'bay' | 'front' | 'sliding'>,
  entry: StorageOpenEntry | undefined,
  groups: readonly MotionGroup[],
  glassTint: string | undefined,
): boolean {
  if (cell.sliding) return entry?.exposedBay === cell.bay;
  if (cell.front === 'GLASS' && (glassTint ?? 'clear') === 'clear') return true;
  if (!entry) return false;
  return groups.some((g) => g.kind !== 'SLIDE' && g.zones.includes(cell.zone) && entry.groups[g.key] === true);
}

const glassTintOf = (item: PlacedItem | undefined): string | undefined => {
  const value = item?.config?.options?.glassTint;
  return typeof value === 'string' ? value : undefined;
};

let installed = false;

/** Wires the view into the host pick once (idempotent). Called by the storage mesh, which exists whenever a storage item does. */
export function installShelfExposure(): void {
  if (installed) return;
  installed = true;
  setShelfExposure((hostId, cell) => {
    const view = useStorageView.getState();
    const item = useEditorStore.getState().scene?.items.find((i) => i.id === hostId);
    return shelfCellExposed(cell, view.open[hostId], view.motion[hostId] ?? [], glassTintOf(item));
  });
  useStorageView.subscribe((state, previous) => {
    if (state.open !== previous.open && useEditorStore.getState().surfacePick) useEditorStore.getState().refreshSurfacePick();
  });
}
