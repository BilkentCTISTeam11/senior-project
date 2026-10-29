import { BadRequestException } from '@nestjs/common';
import { CAPTURE_REGISTRY, resolveCaptureKey } from '@keyif/scene-schema';
import { type SizeRangesCm } from './glb-inspect';

/** Multipart supports JSON arrays and comma-separated keys; JSON PATCH accepts arrays. */
export function parseCaptureKeys(value: unknown): unknown {
  if (Array.isArray(value)) return [...new Set(value)];
  if (typeof value !== 'string') return value;
  if (!value.trim()) return [];
  if (value.trim().startsWith('[')) {
    try {
      return parseCaptureKeys(JSON.parse(value));
    } catch {
      return value;
    }
  }
  return [...new Set(value.split(',').map((key) => key.trim()))];
}
export function assertCaptureKeys(value: unknown): asserts value is string[] {
  if (
    !Array.isArray(value) ||
    value.some((key) => {
      if (typeof key !== 'string') return true;
      const def = CAPTURE_REGISTRY.find((def) => def.key === key);
      return (
        !def ||
        def.deprecated ||
        key === 'unknown' ||
        resolveCaptureKey(key) !== key ||
        !['item', 'fixture'].includes(def.role)
      );
    })
  )
    throw new BadRequestException({
      code: 'PROXY_CAPTURE_KEYS',
      message: 'Use live canonical item or fixture capture keys.',
    });
}
export function assertRanges(r: SizeRangesCm): void {
  if (r.widthMinCm > r.widthMaxCm || r.depthMinCm > r.depthMaxCm || r.heightMinCm > r.heightMaxCm) {
    throw new BadRequestException({
      code: 'PROXY_RANGES',
      message: 'Each minimum must not exceed its maximum.',
    });
  }
}
