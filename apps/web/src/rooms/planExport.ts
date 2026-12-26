import { useSyncExternalStore } from 'react';
import {
  areaTableToCsv,
  homeAreaTable,
  homeCeilingDrawing,
  homePlanDrawing,
  planDrawingToDxf,
  planDxfFileName,
  planSheet,
  planZeroLevel,
  type CeilingPlanRooms,
  type PlanDrawing,
  type PlanDrawingOptions,
  type PlanFurnitureInput,
  type PlanSheet,
} from '@keyif/scene-engine';
import { downloadTextFile } from '../lib/downloadFile';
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

export { downloadBytesFile, downloadTextFile } from '../lib/downloadFile';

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

export type SheetKind = 'survey' | 'furniture' | 'ceiling';

/** The kinds of sheet: the name in the title block (the drawing is in Turkish) and the last part of the file names. */
const SHEETS: Readonly<Record<SheetKind | 'unfolding', { label: string; dxf: string; pdf: string }>> = {
  survey: { label: 'Rölöve planı', dxf: '-rolove-taslak.dxf', pdf: '-rolove-pafta.pdf' },
  // PRO-V1-3: a home design's placed products and their legend.
  furniture: { label: 'Mobilya planı', dxf: '-mobilya.dxf', pdf: '-mobilya-pafta.pdf' },
  // PRO-V2-11: the ceilings of the rooms.
  ceiling: { label: 'Tavan planı', dxf: '-tavan.dxf', pdf: '-tavan-pafta.pdf' },
  // PRO-V2-13: one wall of a room, exported in the editor (`editor/unfolding.ts`).
  unfolding: { label: 'Duvar açınımı', dxf: '-acinim.dxf', pdf: '-acinim-pafta.pdf' },
};
/** `mutfak-duvar-2-acinim.dxf` */
export const unfoldingFileName = (roomName: string, wall: string, format: 'dxf' | 'pdf'): string => fileName(roomName, wall, SHEETS.unfolding[format]);
const fileName = (homeName: string, levelName: string | null, suffix: string): string => planDxfFileName(homeName, levelName).replace(/-rolove-taslak\.dxf$/, suffix);

/** PRO-V2-11: the ceiling plan, a web build flag (`.env.example`); empty = today's dialog. */
export const ceilingPlanEnabled = (flag: string | undefined = import.meta.env.VITE_CEILING_PLAN as string | undefined): boolean => flag === '1';

/** What a sheet is drawn from besides the home; nothing for the survey. */
export interface SheetData {
  furniture?: PlanFurnitureInput;
  /** Throws `CeilingPlanError` while drawing when a room of it cannot be drawn. */
  ceiling?: CeilingPlanRooms;
}
const drawingOf = (home: HomeDetail, levelId: string, data: SheetData, options: PlanDrawingOptions): PlanDrawing =>
  data.ceiling ? homeCeilingDrawing(home, data.ceiling, levelId, options) : homePlanDrawing(home, levelId, { ...options, furniture: data.furniture });

/** One DXF per chosen level, every level drawn in the same frame (see `homePlanDrawing`). File names are made unique per level. */
export function buildDxfFiles(home: HomeDetail, levelIds: readonly string[], zeroLevelId: string | null, outerWallThickness: number | null, data: SheetData = {}): DxfFile[] {
  const suffix = SHEETS[data.ceiling ? 'ceiling' : data.furniture ? 'furniture' : 'survey'].dxf;
  const used = new Set<string>();
  return levelIds.flatMap((levelId) => {
    const level = home.levels.find((l) => l.id === levelId);
    if (!level) return [];
    const drawing = drawingOf(home, levelId, data, { homeName: home.name, zeroLevelId, outerWallThickness });
    let name = fileName(home.name, level.name, suffix);
    if (used.has(name)) name = name.replace(/\.dxf$/, `-${used.size + 1}.dxf`);
    used.add(name);
    return [{ name, content: planDrawingToDxf(drawing) }];
  });
}

export type SheetPaper = 'A3' | 'A4';
export type SheetScale = 50 | 100;

export interface SheetRequest {
  kind: SheetKind;
  paper: SheetPaper;
  scale: SheetScale;
  /** Title-block values the user may have edited; the sheet name, scale, page number and date are filled in here. */
  project: string;
  client: string;
  drawnBy: string;
  revision: string;
  date: Date;
}

export type SheetBuild =
  | { ok: true; sheets: PlanSheet[]; name: string; title: string }
  | { ok: false; level: string; part: 'plan' | 'blocks'; need: { w: number; h: number }; have: { w: number; h: number } };

/** dd.mm.yyyy in local time (the title block's date). */
export const sheetDate = (d: Date): string =>
  `${String(d.getDate()).padStart(2, '0')}.${String(d.getMonth() + 1).padStart(2, '0')}.${d.getFullYear()}`;

/**
 * PRO-V1-4: one paper-space sheet per chosen level, at the exact scale (`planSheet` refuses a level that does not fit rather than shrink it).
 * The drawing is built in sheet mode (notes, legend and level marks go to paper space) with the annotation scale of the sheet's scale, so plotted
 * text is the same size at 1/50 and 1/100. Of `data` only what the request's kind draws is used.
 */
export function buildPlanSheets(
  home: HomeDetail,
  levelIds: readonly string[],
  zeroLevelId: string | null,
  outerWallThickness: number | null,
  request: SheetRequest,
  data: SheetData = {},
): SheetBuild {
  const levels = levelIds.flatMap((id) => home.levels.find((l) => l.id === id) ?? []);
  const { label, pdf } = SHEETS[request.kind];
  const own: SheetData = request.kind === 'survey' ? {} : { [request.kind]: data[request.kind] };
  const sheets: PlanSheet[] = [];
  for (const [i, level] of levels.entries()) {
    const drawing = drawingOf(home, level.id, own, {
      homeName: home.name,
      zeroLevelId,
      outerWallThickness,
      sheet: true,
      annotationScale: request.scale === 100 ? 2 : 1,
    });
    const result = planSheet(drawing, {
      paper: request.paper,
      scale: request.scale,
      fields: {
        project: request.project.trim(),
        client: request.client.trim(),
        sheetName: `${label} – ${level.name}`,
        date: sheetDate(request.date),
        drawnBy: request.drawnBy.trim(),
        revision: request.revision.trim(),
        pageNo: i + 1,
        pageCount: levels.length,
      },
    });
    if (!result.ok) return { ok: false, level: level.name, part: result.part, need: result.need, have: result.have };
    sheets.push(result.sheet);
  }
  const only = levels.length === 1 ? levels[0]!.name : null;
  const name = fileName(home.name, only, pdf);
  return { ok: true, sheets, name, title: `${home.name} – ${label}` };
}

/** `<home>-alan-tablosu.csv`, folded like the DXF names. */
export function areaCsvFileName(homeName: string): string {
  return fileName(homeName, null, '-alan-tablosu.csv');
}

export function buildAreaCsv(home: HomeDetail, zeroLevelId: string | null): string {
  return areaTableToCsv(homeAreaTable(home, { zeroLevelId }));
}

/** The level that would be ±0,00 with no choice made. */
export const defaultZeroLevel = (home: HomeDetail): string | null => planZeroLevel(home, null);
