import { Vector3 } from 'three';
import { pointCandela, pointInPolygon, softSpotCandela, type RenderLight, type RenderVec3 } from '@keyif/scene-engine';
import type { Vec2 } from '@keyif/scene-schema';
import { emitterCells, nativePanel } from './render/emitterCells';
import { worldToIes } from './render/iesResolve';
import { iesSpotIntensityCandela, type ParsedIesProfile } from './render/iesTexture';

/** LV-10: direct incident illuminance on an unobstructed horizontal plane. No daylight, bounce,
 * integrated millwork LEDs or visibility rays. The calculation is independent of camera exposure. */
type Intensity = (direction: Vector3) => number;
const radians = Math.PI / 180;
const clampUnit = (x: number) => Math.max(-1, Math.min(x, 1));

/** Same local frame, inset texel centres and azimuth wrap as the WebGPU sampler. */
function iesDistribution(light: RenderLight, profile: ParsedIesProfile): Intensity {
  const basis = worldToIes(light);
  const peak = iesSpotIntensityCandela(profile, light.lumens);
  const local = new Vector3();
  const { width, height, data } = profile.texture.image;
  if (!data || !width || !height) return analyticDistribution(light);
  const sample = (x: number, y: number) => data[y * width + x]!;
  return (direction) => {
    local.copy(direction).applyMatrix4(basis);
    const u = Math.acos(clampUnit(-local.z)) / Math.PI * (width - 1);
    const v = profile.symmetric ? 0 : ((Math.atan2(local.y, local.x) / (2 * Math.PI) + 1) % 1) * height;
    const x = Math.floor(u);
    const y = Math.floor(v);
    const right = Math.min(width - 1, x + 1);
    const row = (j: number) => sample(x, j) * (1 - (u - x)) + sample(right, j) * (u - x);
    return peak * (row(y) * (1 - (v - y)) + row((y + 1) % height) * (v - y));
  };
}

function analyticDistribution(light: RenderLight): Intensity {
  if (light.kind === 'POINT') {
    const cd = pointCandela(light.lumens);
    return () => cd;
  }
  const axis = new Vector3(...light.direction);
  if (light.kind !== 'SPOT') return (d) => light.lumens * Math.max(0, axis.dot(d)) / Math.PI;
  const beam = light.beamDeg ?? 100;
  const soft = light.penumbra ?? 0.25;
  const half = Math.min(Math.PI / 2 - 0.001, beam * radians / 2);
  const full = Math.cos(half * (1 - soft));
  const cutoff = Math.cos(half);
  const peak = softSpotCandela(light.lumens, half * 2 / radians, soft);
  return (direction) => {
    const cosine = axis.dot(direction);
    if (cosine <= cutoff) return 0;
    if (cosine >= full) return peak;
    const t = (cosine - cutoff) / (full - cutoff);
    return peak * t * t * (3 - 2 * t);
  };
}

function positions(light: RenderLight, useIes: boolean): readonly RenderVec3[] {
  if (light.bulbs?.length) return light.bulbs;
  if (light.kind === 'AREA_RECT' && !useIes) {
    // Nine equal-area cells approximate a finite rectangle at desk height.
    const axis = new Vector3(...light.axis);
    const across = new Vector3(...light.direction).cross(axis).normalize();
    return Array.from({ length: 9 }, (_, i) => new Vector3(...light.position)
      .addScaledVector(axis, (i % 3 - 1) * light.size.width / 3)
      .addScaledVector(across, (Math.floor(i / 3) - 1) * light.size.height / 3).toArray());
  }
  if (light.kind === 'AREA_RECT' || light.kind === 'LINE' || light.kind === 'STRIP') {
    return emitterCells(light).map((s) => s.position);
  }
  return [light.position];
}

export function planeMeter(lights: readonly RenderLight[], maps: ReadonlyMap<string, ParsedIesProfile> = new Map()) {
  const samples = lights.filter((light) => light.lumens > 0).map((light) => {
    const profile = nativePanel(light) ? undefined : maps.get(light.id);
    return { points: positions(light, !!profile), intensity: profile ? iesDistribution(light, profile) : analyticDistribution(light) };
  });
  const direction = new Vector3();
  return (x: number, y: number, z: number) => {
    let total = 0;
    for (const { points, intensity } of samples) {
      for (const [sx, sy, sz] of points) {
        if (sy <= y) continue;
        direction.set(x - sx, y - sy, z - sz);
        const distanceSq = direction.lengthSq();
        // A point approximation is singular inside a lamp. Bound the near field to five centimetres.
        direction.normalize();
        total += intensity(direction) * -direction.y / (points.length * Math.max(0.0025, distanceSq));
      }
    }
    return total;
  };
}

export interface PlaneCell {
  col: number;
  row: number;
  x: number;
  z: number;
  lux: number;
}

export function sampleWorkingPlane(
  polygon: readonly Vec2[], height: number, lights: readonly RenderLight[], maps?: ReadonlyMap<string, ParsedIesProfile>,
) {
  if (polygon.length < 3) return null;
  const xs = polygon.map((p) => p[0]);
  const zs = polygon.map((p) => p[1]);
  const x0 = Math.min(...xs);
  const z0 = Math.min(...zs);
  const width = Math.max(...xs) - x0;
  const depth = Math.max(...zs) - z0;
  if (!(width > 0 && depth > 0) || !Number.isFinite(width + depth + height)) return null;
  // A bounded CPU grid remains usable on a phone, even for large rooms.
  const side = Math.max(width, depth) / 24;
  const cols = Math.max(1, Math.round(width / side));
  const rows = Math.max(1, Math.round(depth / side));
  const dx = width / cols;
  const dz = depth / rows;
  const read = planeMeter(lights, maps);
  const cells: PlaneCell[] = [];
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const x = x0 + (col + 0.5) * dx;
      const z = z0 + (row + 0.5) * dz;
      if (pointInPolygon([x, z], polygon)) cells.push({ col, row, x, z, lux: read(x, height, z) });
    }
  }
  if (!cells.length) return null;
  const values = cells.map((cell) => cell.lux);
  const mean = values.reduce((sum, v) => sum + v, 0) / values.length;
  const min = Math.min(...values);
  const max = Math.max(...values);
  return { cells, min, mean, max, uniformity: mean > 0 ? min / mean : 0, x0, z0, width, depth, dx, dz, cols, rows };
}
