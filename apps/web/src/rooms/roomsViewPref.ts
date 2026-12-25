export type RoomsView = 'list' | 'grid';

export const ROOMS_VIEW_KEY = 'renoda.rooms.view';

export function readRoomsView(): RoomsView {
  try {
    return window.localStorage.getItem(ROOMS_VIEW_KEY) === 'grid' ? 'grid' : 'list';
  } catch {
    return 'list';
  }
}

export function saveRoomsView(view: RoomsView): void {
  try {
    window.localStorage.setItem(ROOMS_VIEW_KEY, view);
  } catch {
    /* private window or blocked storage: the choice lasts until reload */
  }
}
