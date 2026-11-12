import type { CaptureResult } from './types';

/**
 * E22c: the raw scan entries are numbered doors first, then windows, then openings (the order `normalizeCapture`
 * reads them), the same numbering as the `sourceIndices` of the local review metadata. Used by the home review to
 * let the user leave out one of two conflicting scanned openings; nothing is ever uploaded from here.
 */
export interface ScanOpeningDescription {
  index: number;
  type: 'DOOR' | 'WINDOW' | 'OPENING';
  width: number;
  height: number;
}

const groups = (scan: CaptureResult) => [['DOOR', scan.doors], ['WINDOW', scan.windows], ['OPENING', scan.openings]] as const;

export function describeScanOpenings(scan: CaptureResult, indices: readonly number[]): ScanOpeningDescription[] {
  const wanted = new Set(indices);
  const out: ScanOpeningDescription[] = [];
  let index = 0;
  for (const [type, entries] of groups(scan)) {
    for (const entry of entries) {
      if (wanted.has(index)) out.push({ index, type, width: entry.dimensions.x, height: entry.dimensions.y });
      index++;
    }
  }
  return out;
}

/** A copy of the scan without the given entries; the input is never mutated. */
export function excludeScanOpenings<T extends CaptureResult>(scan: T, excluded: readonly number[] | undefined): T {
  if (!excluded?.length) return scan;
  const skip = new Set(excluded);
  let index = 0;
  const keep = <E,>(entries: readonly E[]): E[] => entries.filter(() => !skip.has(index++));
  return { ...scan, doors: keep(scan.doors), windows: keep(scan.windows), openings: keep(scan.openings) };
}

/** The entry number in the original scan of the `source`-th entry that is left after `excluded` were removed. */
export function originalOpeningIndex(source: number, excluded: readonly number[] | undefined): number {
  const skip = new Set(excluded ?? []);
  for (let index = 0, left = -1; ; index++) {
    if (!skip.has(index) && ++left === source) return index;
  }
}

/** Number of raw opening entries (doors, windows, openings) of a scan. */
export function scanOpeningCount(scan: CaptureResult): number {
  return scan.doors.length + scan.windows.length + scan.openings.length;
}

/** The excluded entry numbers as stored in the ledger, sanitised on read: integers in range of the scan, unique, sorted. */
export function sanitizeExcluded(scan: CaptureResult, value: unknown): number[] {
  if (!Array.isArray(value)) return [];
  const count = scanOpeningCount(scan);
  return [...new Set(value.filter((entry): entry is number => Number.isInteger(entry) && entry >= 0 && entry < count))].sort((a, b) => a - b);
}

/** Every entry of the scan that is not already left out (the fallback list when a conflict names no source entries). */
export function remainingScanOpenings(scan: CaptureResult, excluded: readonly number[]): ScanOpeningDescription[] {
  const skip = new Set(excluded);
  const all = describeScanOpenings(scan, Array.from({ length: scanOpeningCount(scan) }, (_, index) => index));
  return all.filter((entry) => !skip.has(entry.index));
}
