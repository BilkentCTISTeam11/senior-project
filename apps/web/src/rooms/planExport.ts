import { useSyncExternalStore } from 'react';
import {
  areaTableToCsv,
  homeAreaTable,
  homePlanDrawing,
  planDrawingToDxf,
  planDxfFileName,
  planZeroLevel,
  type PlanFurnitureInput,
} from '@keyif/scene-engine';
import type { HomeDetail } from './homes.api';

/** P3-8c-1: the one-time "this drawing is not an official document" acknowledgement lives in this localStorage key. */
export const PLAN_ACK_KEY = 'renoda.planExport.ack';
/** The API's bounds for `outerWallThickness`, metres (the dialog works in centimetres). */
export const OUTER_WALL_MIN_M = 0.05;
export const OUTER_WALL_MAX_M = 1;

function readAck(): boolean {
  try {
    return window.localStorage.getItem(PLAN_ACK_KEY) === '1';
  } catch {
    return false;
  }
}

let acknowledged = readAck();
const listeners = new Set<() => void>();

/** Remembers the acknowledgement (storage may be unavailable: it then holds for this page only). */
export function acknowledgePlanExport(): void {
  acknowledged = true;
  try {
    window.localStorage.setItem(PLAN_ACK_KEY, '1');
  } catch {
    /* private window or blocked storage: the acknowledgement lasts until reload */
  }
  listeners.forEach((l) => l());
}

/** Test hook: forget the in-memory value and read the storage again. */
export function resetPlanExportAck(): void {
  acknowledged = readAck();
  listeners.forEach((l) => l());
}

/** The shared acknowledgement state: the dialog and the area table card both read it. */
export function usePlanExportAck(): boolean {
  return useSyncExternalStore(
    (cb) => { listeners.add(cb); return () => { listeners.delete(cb); }; },
    () => acknowledged,
    () => false,
  );
}

/** Blob + anchor download; returns nothing, the browser decides where the file goes. */
export function downloadTextFile(name: string, content: string, mime: string): void {
  const url = URL.createObjectURL(new Blob([content], { type: mime }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  // Long enough for a slow browser to have started reading the blob.
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** Pause between the clicks of a multi-file download (browsers ask before, or drop, a burst of downloads from one click). */
export const DOWNLOAD_STAGGER_MS = 300;

/** Downloads the files one after the other, the first at once and each next one `DOWNLOAD_STAGGER_MS` later. */
export async function downloadTextFiles(files: readonly { name: string; content: string }[], mime: string): Promise<void> {
  for (const [i, file] of files.entries()) {
    if (i > 0) await new Promise<void>((resolve) => setTimeout(resolve, DOWNLOAD_STAGGER_MS));
    downloadTextFile(file.name, file.content, mime);
  }
}

export interface DxfFile {
  name: string;
  content: string;
}

/**
 * One DXF per chosen level, every level drawn in the same frame (see `homePlanDrawing`). File names are made unique per level. With `furniture`
 * (PRO-V1-3, a home design's placed products) each level carries its products and legend and the file is `<home>-<level>-mobilya.dxf`.
 */
export function buildDxfFiles(home: HomeDetail, levelIds: readonly string[], zeroLevelId: string | null, outerWallThickness: number | null, furniture?: PlanFurnitureInput): DxfFile[] {
  const used = new Set<string>();
  return levelIds.flatMap((levelId) => {
    const level = home.levels.find((l) => l.id === levelId);
    if (!level) return [];
    const drawing = homePlanDrawing(home, levelId, { homeName: home.name, zeroLevelId, outerWallThickness, furniture });
    let name = planDxfFileName(home.name, level.name);
    if (furniture) name = name.replace(/-rolove-taslak\.dxf$/, '-mobilya.dxf');
    if (used.has(name)) name = name.replace(/\.dxf$/, `-${used.size + 1}.dxf`);
    used.add(name);
    return [{ name, content: planDrawingToDxf(drawing) }];
  });
}

/** `<home>-alan-tablosu.csv`, folded like the DXF names. */
export function areaCsvFileName(homeName: string): string {
  return planDxfFileName(homeName).replace(/-rolove-taslak\.dxf$/, '-alan-tablosu.csv');
}

export function buildAreaCsv(home: HomeDetail, zeroLevelId: string | null): string {
  return areaTableToCsv(homeAreaTable(home, { zeroLevelId }));
}

/** The level that would be ±0,00 with no choice made. */
export const defaultZeroLevel = (home: HomeDetail): string | null => planZeroLevel(home, null);
