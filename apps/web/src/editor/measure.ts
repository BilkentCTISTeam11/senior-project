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
/** HUMAN-01: `person` is the 165 cm human scale reference figure in the 3D view. */
export type MeasurementKind = 'room' | 'dimensions' | 'spacing' | 'person';
export type MeasurementPrefs = Record<MeasurementKind, boolean>;

export const NO_MEASUREMENTS: MeasurementPrefs = { room: false, dimensions: false, spacing: false, person: false };

/**
 * Reads the remembered choice. The first version stored a single on/off flag under the same key
 * ('true' meant every overlay), so that value keeps meaning "all three on" (the human figure, added later, stays off).
 * Anything unreadable is "off".
 */
export function parseMeasurementPrefs(raw: string | null): MeasurementPrefs {
  if (raw === 'true') return { room: true, dimensions: true, spacing: true, person: false };
  if (raw === null || raw === 'false') return { ...NO_MEASUREMENTS };
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return { ...NO_MEASUREMENTS };
    const value = parsed as Partial<Record<MeasurementKind, unknown>>;
    return {
      room: value.room === true,
      dimensions: value.dimensions === true,
      spacing: value.spacing === true,
      person: value.person === true,
    };
  } catch {
    return { ...NO_MEASUREMENTS };
  }
}

type Point = readonly [number, number];

function closestOnSegment(p: Point, a: Point, b: Point): [number, number] {
  const dx = b[0] - a[0];
  const dz = b[1] - a[1];
  const length2 = dx * dx + dz * dz;
  const t = length2 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / length2)) : 0;
  return [a[0] + dx * t, a[1] + dz * t];
}

/**
 * 54-D: the two nearest points of two outlines on the floor (closed polygons, or a 2-point wall
 * segment), for drawing a spacing line between them. Overlapping outlines still get their
 * nearest boundary points; the validator's own distance stays the number shown.
 */
export function closestPointPair(
  a: readonly Point[],
  b: readonly Point[],
): { from: [number, number]; to: [number, number]; distance: number } {
  const edges = (poly: readonly Point[]): [Point, Point][] =>
    poly.length === 2 ? [[poly[0]!, poly[1]!]] : poly.map((p, i) => [p, poly[(i + 1) % poly.length]!]);
  let best = { from: [a[0]![0], a[0]![1]] as [number, number], to: [b[0]![0], b[0]![1]] as [number, number], distance: Infinity };
  for (const p of a)
    for (const [s, e] of edges(b)) {
      const q = closestOnSegment(p, s, e);
      const d = Math.hypot(p[0] - q[0], p[1] - q[1]);
      if (d < best.distance) best = { from: [p[0], p[1]], to: q, distance: d };
    }
  for (const p of b)
    for (const [s, e] of edges(a)) {
      const q = closestOnSegment(p, s, e);
      const d = Math.hypot(p[0] - q[0], p[1] - q[1]);
      if (d < best.distance) best = { from: q, to: [p[0], p[1]], distance: d };
    }
  return best;
}
