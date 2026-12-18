import { useSyncExternalStore } from 'react';
import { type OpeningRect } from '@keyif/scene-engine';
import { useEditorStore } from '../editor.store';

/**
 * Task 57-A/B: what the loaded model of each fitted door/window product says about its glass, keyed by
 * opening id. An entry exists only while a model is mounted and loaded (`Model`'s `onGlass`), so a
 * product still loading, or one whose model failed, has none and its procedural fallback decides. The
 * render's daylight facts (`windowFillFacts`) read it (S1-03a retired the live window fill and sun-shadow stand-in). Outside the document: it only
 * describes the loaded assets, so it is never saved and needs no undo.
 *
 * Each report is registered separately and removed only by its own unregister, so one instance
 * unmounting (a remount, a Suspense swap) cannot delete another's entry for the same opening; the
 * newest live report wins. Everything is dropped when another design loads (the models report again).
 */
export interface OpeningGlass {
  /** Union bounds of the model's glass meshes in the opening's local frame (x along the wall, y up, both
   *  from its centre, door shut), or null when the model has no glass. */
  bounds: OpeningRect | null;
  /**
   * CV2-16g1b-1b-render: how far (m) a sliding IN_FRAME door's moving pane travels when open (a sürme keeps its fixed pane and clears a strip that wide).
   * Absent for every other product; the window fill then gives an open door the full fill.
   */
  slideTravel?: number;
}

type Entry = { token: number; glass: OpeningGlass };
const reports = new Map<string, Entry[]>();
let snapshotValue: ReadonlyMap<string, OpeningGlass> = new Map();
let nextToken = 0;
const listeners = new Set<() => void>();

function publish(): void {
  const next = new Map<string, OpeningGlass>();
  for (const [id, entries] of reports) {
    const latest = entries[entries.length - 1];
    if (latest) next.set(id, latest.glass);
  }
  snapshotValue = next;
  listeners.forEach((listener) => listener());
}

/**
 * Records a loaded model's glass for an opening; the returned function removes exactly this report. A
 * report made for a design other than the loaded one (a model of the previous design still settling) is
 * ignored.
 */
export function registerOpeningGlass(openingId: string, glass: OpeningGlass, designId: string | null): () => void {
  if (designId !== useEditorStore.getState().designId) return () => {};
  const token = nextToken++;
  reports.set(openingId, [...(reports.get(openingId) ?? []), { token, glass }]);
  publish();
  return () => {
    const entries = reports.get(openingId);
    if (!entries?.some((e) => e.token === token)) return;
    const rest = entries.filter((e) => e.token !== token);
    if (rest.length) reports.set(openingId, rest);
    else reports.delete(openingId);
    publish();
  };
}

/** Drops every report (another design loaded). */
export function resetOpeningGlass(): void {
  if (!reports.size) return;
  reports.clear();
  publish();
}

useEditorStore.subscribe((state, previous) => {
  if (state.designId !== previous.designId) resetOpeningGlass();
});

export function subscribeOpeningGlass(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const snapshot = () => snapshotValue;

/** LV-8i: the current reports outside React (the render hand-over reads them once). Same map `useOpeningGlass` hands out. */
export const getOpeningGlass = (): ReadonlyMap<string, OpeningGlass> => snapshotValue;

/** Loaded fitted opening models, by opening id. A new map on every change. */
export function useOpeningGlass(): ReadonlyMap<string, OpeningGlass> {
  return useSyncExternalStore(subscribeOpeningGlass, snapshot, snapshot);
}

/**
 * The glass's share of the opening's area (0..1): the union bounds clamped to the opening. 0 without
 * glass.
 */
export function glassShare(glass: OpeningGlass, width: number, height: number): number {
  const b = glass.bounds;
  if (!b || !(width > 0) || !(height > 0)) return 0;
  const w = Math.max(0, Math.min(b.maxX, width / 2) - Math.max(b.minX, -width / 2));
  const h = Math.max(0, Math.min(b.maxY, height / 2) - Math.max(b.minY, -height / 2));
  return Math.min(1, (w * h) / (width * height));
}
