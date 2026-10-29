import { captureTransform, sampleScanV2 } from '../sample';
import type { CaptureResultV2 } from '../types';

/** Synthetic v2 variant using the field-test measurements; not a real raw scan recording. */
export function guidanceScan(): CaptureResultV2 {
  const raw = sampleScanV2();
  const ceiling = 2.661;
  raw.walls.forEach((wall) => {
    wall.dimensions.y = ceiling;
    wall.transform[13] = ceiling / 2;
  });
  raw.sections.push({ label: 'kitchen', center: { x: 1, y: 0, z: 1 }, story: raw.story });
  raw.objects = [
    ['bulkhead-1', 'storage', 2.178, 0.473],
    ['bulkhead-2', 'storage', 2.063, 0.588],
    ['cabinet-1', 'storage', 1.738, 0.913],
    ['cabinet-2', 'storage', 1.738, 0.913],
    ['step', 'stairs', 0, 0.324],
    ['stairs', 'stairs', 0, 1.625],
  ].map(([identifier, category, bottom, height], index) => ({
    identifier: String(identifier), category: String(category),
    transform: captureTransform(1 + index / 2, Number(bottom) + Number(height) / 2, 2),
    dimensions: { x: 0.8, y: Number(height), z: 0.5 },
    confidence: 'high', story: raw.story,
    ...(category === 'storage' ? { attributes: { storageType: 'cabinet' as const } } : {}),
  }));
  raw.windows[0]!.dimensions.x = 3.75;
  raw.doors[0]!.confidence = 'low';
  raw.session.instructions.turnOnLight = { transitions: 1, seconds: 4 };
  return raw;
}
