import type { RoomDocument } from '@keyif/scene-schema';

/**
 * LV-8a: the list editors (and the `shapes: 2` marker) are available only when the API is known to accept them. An API
 * that predates the marker answers 400 to `shapes` (`forbidNonWhitelisted`), so the gate controls the whole list path:
 * off means today's single-area editor and today's payload, with no marker.
 *
 * The API reports nothing today, so the gate is any of (kept in one mockable place):
 *  - the build flag `VITE_AREA_LISTS=1` (staging, manual tests, the release that ships with the API);
 *  - a room response carrying `shapesSupported >= 2` (the API capability field; follow-up, the API does not send it yet);
 *  - the room already holds list data (more than one area of a kind, a band, holes or a group): only an API that supports
 *    the marker could have stored it, and that room cannot be edited correctly by the single-area editor.
 */
export type AreaListRoom = Pick<RoomDocument, 'raisedAreas' | 'ceilingAreas'> | null | undefined;

export function roomHoldsListData(room: AreaListRoom): boolean {
  if (!room) return false;
  const areas = [...room.raisedAreas, ...room.ceilingAreas];
  // A ceiling area with a free polygon is old data (LV-5c); a raised polygon without a split is new (it was refused before).
  return (
    room.raisedAreas.length > 1 ||
    room.ceilingAreas.length > 1 ||
    room.raisedAreas.some((a) => a.polygon && !a.split) ||
    areas.some((a) => a.bandSplit || (a.holes?.length ?? 0) > 0 || a.groupId !== undefined)
  );
}

/** True when a stored ceiling area is a ring (carries holes): only an API with the `shapes: 3` rules could have stored it. */
export function roomHoldsCeilingRing(room: AreaListRoom): boolean {
  return Boolean(room?.ceilingAreas.some((a) => (a.holes?.length ?? 0) > 0));
}

/**
 * LV-8b step 2: "Orta açıklık ekle" for ceiling areas (ring-shaped ceiling areas) is offered only when the API is known to accept
 * `shapes: 3`, so an 8b web never creates a ring against an API without the ring rules (`CEILING_HOLES_UNSUPPORTED`). The gate is any of:
 *  - the build flag `VITE_CEILING_HOLES=1` (staging, manual tests, the release that ships with the API ring rules);
 *  - a room response carrying `shapesSupported >= 3`;
 *  - the room already holds a ceiling ring (an API that stored it accepts the marker).
 * It needs the list mode (`areaListsEnabled`), which the caller combines.
 */
export function ceilingHolesEnabled(view: { shapesSupported?: number } | null | undefined, room: AreaListRoom, flag?: string): boolean {
  const build = flag ?? (import.meta.env.VITE_CEILING_HOLES as string | undefined);
  return build === '1' || (view?.shapesSupported ?? 0) >= 3 || roomHoldsCeilingRing(room);
}

export function areaListsEnabled(view: { shapesSupported?: number } | null | undefined, room: AreaListRoom, flag?: string): boolean {
  const build = flag ?? (import.meta.env.VITE_AREA_LISTS as string | undefined);
  return build === '1' || (view?.shapesSupported ?? 0) >= 2 || roomHoldsListData(room);
}

/**
 * LV-8b step 3: the visual plan editor (`editor.areaEdit`). Default OFF in production: it is on only in a build with
 * `VITE_AREA_EDIT=1` (same mechanism as `VITE_AREA_LISTS`, so staging, the owner's phone build and tests can switch it).
 * Flag off = today's plan and today's list: no store write, no handle, no new prop. It also needs the list mode (the edits flow
 * into the list draft), which `DimensionsTab` combines with `areaListsEnabled`.
 */
export function areaEditEnabled(flag?: string): boolean {
  return (flag ?? (import.meta.env.VITE_AREA_EDIT as string | undefined)) === '1';
}

/**
 * LV-8b step 4: the 3D "Düzenle" handles (`editor.areaEdit3d`). A sub-flag of the plan editor: it needs `VITE_AREA_EDIT=1` AND
 * `VITE_AREA_EDIT_3D=1`, both default OFF. Flag off = today's 3D exactly (no handle, no draft source switch, no button).
 */
export function areaEdit3dEnabled(flag?: string, editFlag?: string): boolean {
  return areaEditEnabled(editFlag) && (flag ?? (import.meta.env.VITE_AREA_EDIT_3D as string | undefined)) === '1';
}

/**
 * LV-8d (8d-1c): the ceiling frame "Kesit" editor (salon slope, double tray, custom steps). Default OFF: it is on only in a build with
 * `VITE_FRAME_PROFILE=1` (same mechanism as `VITE_AREA_LISTS`, which it also needs: the row lives in the list editor, `DimensionsTab`
 * combines the two). Flag off = today's frame row; a room that already stores a profile shows the row read-only and the save
 * sends no `ceilingFrame` key, so the stored profile stays.
 */
export function frameProfileEnabled(flag?: string): boolean {
  return (flag ?? (import.meta.env.VITE_FRAME_PROFILE as string | undefined)) === '1';
}

/** A frame with a profile is not editable by this build (no flag, or no list editor): the row is read-only and no frame is sent. */
export function frameProfileLocked(room: { ceilingFrame?: { profile?: unknown } } | null | undefined, editable: boolean): boolean {
  return !editable && Array.isArray(room?.ceilingFrame?.profile);
}

/**
 * LV-8d (8d-2): "Hazır şekil ekle" (perde kovanı, ada) in the ceiling list. Default OFF: it is on only in a build with
 * `VITE_AREA_PRESETS=1`, and it needs the list mode (`VITE_AREA_LISTS`), which `DimensionsTab` combines. The presets are generators of
 * ordinary areas (`groupId` + `preset` are display-only), so the API needs no change; a stored preset group still lists as before
 * with the flag off.
 */
export function areaPresetsEnabled(flag?: string): boolean {
  return (flag ?? (import.meta.env.VITE_AREA_PRESETS as string | undefined)) === '1';
}

/**
 * LV-8d-3 (8d-3b): the "Kalınlık" field of a hand-drawn ceiling area row (a thin slab instead of a solid drop). Default OFF: on only in
 * a build with `VITE_AREA_SLABS=1`, and it needs the list mode (`VITE_AREA_LISTS`), which `DimensionsTab` combines. The cove lip
 * ("Gizli ışık dudağı") and the cloud preset have their own flags (`VITE_FRAME_PROFILE`, `VITE_AREA_PRESETS`). Flag off: no field; a stored
 * thickness is re-sent unchanged by an untouched row (and by every edit that keeps the area), the marker is 5, so nothing is lost.
 */
export function areaSlabsEnabled(flag?: string): boolean {
  return (flag ?? (import.meta.env.VITE_AREA_SLABS as string | undefined)) === '1';
}
