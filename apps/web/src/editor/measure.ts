import { type ValidationResult } from '@keyif/scene-engine';

type Clearance = ValidationResult['clearances'][number];

/** Metres → whole centimetres. Every measurement label the editor shows is in cm, never m. */
export function cm(metres: number): number {
  return Math.round(metres * 100);
}

export function formatCm(metres: number): string {
  return `${cm(metres)} cm`;
}

/** Product size as "width×depth×height cm". */
export function formatDims(size: { width: number; depth: number; height: number }): string {
  return `${cm(size.width)}×${cm(size.depth)}×${cm(size.height)} cm`;
}

export type SpacingLine =
  { kind: 'wall'; cm: number; wallIndex: number } | { kind: 'neighbour'; cm: number };

/**
 * The gaps worth labelling for the selected item: the nearest wall and its nearest neighbours
 * (already sorted by the validator). Labelling every gap would bury the room in text.
 */
export function spacingLines(clearance: Clearance | undefined, maxNeighbours = 2): SpacingLine[] {
  if (!clearance) return [];
  const lines: SpacingLine[] = [];
  if (clearance.nearestWall) {
    lines.push({
      kind: 'wall',
      cm: cm(clearance.nearestWall.distance),
      wallIndex: clearance.nearestWall.wallIndex,
    });
  }
  for (const neighbour of clearance.neighbours.slice(0, maxNeighbours)) {
    lines.push({ kind: 'neighbour', cm: cm(neighbour.distance) });
  }
  return lines;
}

/** The three independent measurement overlays behind the "Ölçüleri göster" menu. */
export type MeasurementKind = 'room' | 'dimensions' | 'spacing';
export type MeasurementPrefs = Record<MeasurementKind, boolean>;

export const NO_MEASUREMENTS: MeasurementPrefs = { room: false, dimensions: false, spacing: false };

/**
 * Reads the remembered choice. The first version stored a single on/off flag under the same key
 * ('true' meant every overlay), so that value keeps meaning "all three on". Anything unreadable is "off".
 */
export function parseMeasurementPrefs(raw: string | null): MeasurementPrefs {
  if (raw === 'true') return { room: true, dimensions: true, spacing: true };
  if (raw === null || raw === 'false') return { ...NO_MEASUREMENTS };
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return { ...NO_MEASUREMENTS };
    const value = parsed as Partial<Record<MeasurementKind, unknown>>;
    return {
      room: value.room === true,
      dimensions: value.dimensions === true,
      spacing: value.spacing === true,
    };
  } catch {
    return { ...NO_MEASUREMENTS };
  }
}
