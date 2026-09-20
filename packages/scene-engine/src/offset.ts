import { type Vec2 } from '@keyif/scene-schema';

const EPSILON = 1e-9;

/**
 * Offsets a counter-clockwise simple polygon outwards. Each output vertex corresponds to
 * the input vertex at the same index and is the mitre intersection of its adjacent edges.
 * Mitres are capped at twice the requested distance to avoid spikes at very sharp corners.
 */
export function offsetPolygon(poly: readonly Vec2[], distance: number): Vec2[] {
  if (distance === 0 || poly.length < 3) return poly.map(([x, z]) => [x, z] as Vec2);

  const limit = Math.abs(distance) * 2;
  return poly.map((current, index) => {
    const previous = poly[(index + poly.length - 1) % poly.length]!;
    const next = poly[(index + 1) % poly.length]!;
    const previousDirection = unitDirection(previous, current);
    const nextDirection = unitDirection(current, next);
    const previousOutward: Vec2 = [previousDirection[1], -previousDirection[0]];
    const nextOutward: Vec2 = [nextDirection[1], -nextDirection[0]];
    const previousLine: Vec2 = [
      current[0] + previousOutward[0] * distance,
      current[1] + previousOutward[1] * distance,
    ];
    const nextLine: Vec2 = [
      current[0] + nextOutward[0] * distance,
      current[1] + nextOutward[1] * distance,
    ];
    const denominator = cross(previousDirection, nextDirection);

    let mitre: Vec2;
    if (Math.abs(denominator) < EPSILON) {
      // A straight (or invalid reversing) join has no stable line intersection.
      mitre = [
        current[0] + (previousOutward[0] + nextOutward[0]) * distance * 0.5,
        current[1] + (previousOutward[1] + nextOutward[1]) * distance * 0.5,
      ];
    } else {
      const betweenLines: Vec2 = [nextLine[0] - previousLine[0], nextLine[1] - previousLine[1]];
      const alongPrevious = cross(betweenLines, nextDirection) / denominator;
      mitre = [
        previousLine[0] + previousDirection[0] * alongPrevious,
        previousLine[1] + previousDirection[1] * alongPrevious,
      ];
    }

    const dx = mitre[0] - current[0];
    const dz = mitre[1] - current[1];
    const mitreLength = Math.hypot(dx, dz);
    if (mitreLength <= limit || mitreLength < EPSILON) return mitre;
    const scale = limit / mitreLength;
    return [current[0] + dx * scale, current[1] + dz * scale] as Vec2;
  });
}

function unitDirection(from: Vec2, to: Vec2): Vec2 {
  const dx = to[0] - from[0];
  const dz = to[1] - from[1];
  const length = Math.hypot(dx, dz);
  return length < EPSILON ? [0, 0] : [dx / length, dz / length];
}

function cross(a: Vec2, b: Vec2): number {
  return a[0] * b[1] - a[1] * b[0];
}
