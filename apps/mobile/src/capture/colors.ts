import { isColorHex, type Vec2, type Vec3 } from '@keyif/scene-schema';
import { wallsOf } from '@keyif/scene-engine';
import type { CaptureElement, CaptureRoomInput } from './types';

/** Key presence follows the raw JSON, including marks normalization may discard. */
export function rawScanHasColors(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(rawScanHasColors);
  if (value && typeof value === 'object') return Object.hasOwn(value, 'colorHex') || Object.hasOwn(value, 'surfaceColors')
    || Object.values(value).some(rawScanHasColors);
  return false;
}
export function normalizedColor(value: unknown): string | undefined {
  const hex = typeof value === 'string' ? value.toLowerCase() : undefined;
  return isColorHex(hex) ? hex : undefined;
}
export function stripCaptureColors(input: CaptureRoomInput): CaptureRoomInput {
  const { surfaceColors: _surfaceColors, ...rest } = input;
  return { ...rest, capturedObjects: input.capturedObjects.map(({ colorHex: _colorHex, ...object }) => object) };
}
function rgb(hex: string) { return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255); }
function lab(hex: string): number[] {
  const [r, g, b] = rgb(hex).map((v) => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4) as [number, number, number];
  const f = (v: number) => v > 216 / 24389 ? Math.cbrt(v) : v * 841 / 108 + 4 / 29;
  const x = f((r * 0.4124564 + g * 0.3575761 + b * 0.1804375) / 0.95047);
  const y = f(r * 0.2126729 + g * 0.7151522 + b * 0.072175);
  const z = f((r * 0.0193339 + g * 0.119192 + b * 0.9503041) / 1.08883);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}
export function deltaE76(a: string, b: string): number {
  const other = lab(b); return Math.hypot(...lab(a).map((v, i) => v - other[i]!));
}
/** Raw walls contribute to simplified polygon edges by projected overlap. */
export function wallEdgeColors(raw: CaptureElement[], polygon: Vec2[], project: (p: Vec3) => Vec2, rotate: (p: Vec3) => Vec2): { walls?: { wallIndex: number; colorHex: string }[] } {
  const sources = raw.flatMap((wall) => {
    const colorHex = normalizedColor(wall.colorHex);
    const m = wall.transform;
    const centre = project({ x: m[12], y: m[13], z: m[14] });
    const dir = rotate({ x: m[0], y: 0, z: m[2] });
    const length = Math.hypot(...dir);
    return length > 0 && wall.dimensions.x > 0
      ? [{ colorHex, centre, dir: dir.map((v) => v / length) as Vec2, width: wall.dimensions.x }] : [];
  });
  const walls = wallsOf(polygon).flatMap((edge) => {
    const candidates = sources.flatMap((wall) => {
      const dot = wall.dir[0] * edge.dir[0] + wall.dir[1] * edge.dir[1];
      const distance = Math.abs((wall.centre[0] - edge.start[0]) * edge.inwardNormal[0] + (wall.centre[1] - edge.start[1]) * edge.inwardNormal[1]);
      const along = (wall.centre[0] - edge.start[0]) * edge.dir[0] + (wall.centre[1] - edge.start[1]) * edge.dir[1];
      const half = wall.width * Math.abs(dot) / 2;
      const overlap = Math.min(edge.length, along + half) - Math.max(0, along - half);
      return Math.abs(dot) >= Math.cos(Math.PI / 18) && distance <= 0.3 + 1e-6 && overlap > 0 ? [{ ...wall, overlap }] : [];
    }).sort((a, b) => b.overlap - a.overlap);
    const winner = candidates[0];
    if (!winner?.colorHex || candidates.slice(1).some((wall) => wall.colorHex && wall.overlap >= edge.length * 0.25 && deltaE76(winner.colorHex!, wall.colorHex) > 10)) return [];
    return [{ wallIndex: edge.index, colorHex: winner.colorHex }];
  });
  return walls.length ? { walls } : {};
}
/** Fourteen localized hue/lightness names, never a hex-only accessibility label. */
export function colorName(hex: string): string {
  const [r, g, b] = rgb(hex) as [number, number, number];
  const max = Math.max(r, g, b), min = Math.min(r, g, b), lightness = (max + min) / 2;
  if (lightness < 0.1) return 'black';
  if (lightness > 0.94) return 'white';
  if (max - min < 0.12) return lightness >= 0.65 ? 'lightGray' : 'gray';
  const d = max - min;
  const hue = ((max === r ? (g - b) / d : max === g ? (b - r) / d + 2 : (r - g) / d + 4) * 60 + 360) % 360;
  const saturation = d / (1 - Math.abs(2 * lightness - 1));
  if (hue >= 15 && hue <= 65 && lightness < 0.5) return 'brown';
  if (hue >= 20 && hue <= 65 && lightness >= 0.65 && saturation <= 0.6) return 'beige';
  return hue < 15 || hue >= 345 ? 'red' : hue < 45 ? 'orange' : hue < 70 ? 'yellow' : hue < 165 ? 'green' : hue < 200 ? 'cyan' : hue < 260 ? 'blue' : hue < 300 ? 'purple' : 'pink';
}
