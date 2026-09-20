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
