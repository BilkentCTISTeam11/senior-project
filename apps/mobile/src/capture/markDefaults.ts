import { CAPTURE_REGISTRY, captureKeyLabel, foldCaptureText, searchCaptureKeys, type AnchorType } from '@keyif/scene-schema';

export const QUICK_MARK_KEYS = [
  'lighting.chandelier', 'lighting.pendant', 'lighting.spotlight', 'textiles.curtain',
  'openings.glass_door', 'climate.air_conditioner', 'textiles.rug', 'climate.radiator',
] as const;
export function pickableCaptureKey(key: string): boolean {
  const def = CAPTURE_REGISTRY.find((entry) => entry.key === key);
  return !!def && !def.deprecated && key !== 'unknown' && (['item', 'fixture', 'structure'].includes(def.role) || key === 'openings.glass_door');
}
/** One registry, shared folding and ordered quick entries; native receives no handwritten taxonomy. */
export function markKeysJSON(locale: 'tr' | 'en'): string {
  const keys = [...QUICK_MARK_KEYS, ...searchCaptureKeys('', locale).filter((key) => !QUICK_MARK_KEYS.includes(key as typeof QUICK_MARK_KEYS[number]))].filter(pickableCaptureKey);
  const entries = keys.map((key) => {
    const def = CAPTURE_REGISTRY.find((entry) => entry.key === key)!;
    const name = captureKeyLabel(key, locale);
    return { key, name, anchors: def.allowedAnchors, terms: [name, key, ...def.synonymsTr].map(foldCaptureText) };
  });
  const json = JSON.stringify(entries);
  if (encodeURIComponent(json).replace(/%[A-F0-9]{2}|./g, 'x').length > 65536) {
    if (__DEV__) console.warn('Mark keys exceed native limit; using quick keys only');
    return JSON.stringify(entries.filter((entry) => QUICK_MARK_KEYS.includes(entry.key as typeof QUICK_MARK_KEYS[number])));
  }
  return json;
}
const sizes: Record<string, readonly [number, number, number]> = {
  'lighting.chandelier': [0.6, 0.6, 0.6], 'lighting.pendant': [0.35, 0.35, 0.5],
  'lighting.spotlight': [0.1, 0.1, 0.05], 'textiles.curtain': [2, 0.15, 2.4],
  'climate.air_conditioner': [0.9, 0.25, 0.3], 'textiles.rug': [2, 1.4, 0.01],
  'climate.radiator': [1, 0.1, 0.6],
};
const generic: Record<AnchorType, readonly [number, number, number]> = {
  FLOOR: [0.6, 0.6, 0.6], WALL: [0.6, 0.15, 0.6], CEILING: [0.4, 0.4, 0.4], SURFACE: [0.3, 0.3, 0.3],
};
export function markSize(key: string, anchor: AnchorType, ceiling: number) {
  const [width, depth, height] = key === 'structure.wall' ? [1.2, 0.1, ceiling]
    : key === 'structure.column' ? [0.4, 0.4, ceiling] : sizes[key] ?? generic[anchor];
  return { width, depth, height: Math.min(height, ceiling) };
}
/** Flat detector keys: the box's second side is a foreshortened depth, not a height. */
export const FLAT_DETECTED_KEYS: readonly string[] = ['textiles.rug', 'lighting.ceiling', 'lighting.spotlight', 'lighting.track'];
/**
 * A detected box keeps the measured sides it can see: width and height for upright keys, width and depth for flat
 * keys; the third side comes from the defaults. Each measured side stays within half and twice its default and at
 * least 5 cm; heights never exceed the ceiling.
 */
export function detectedMarkSize(key: string, anchor: AnchorType, ceiling: number, measured: readonly [number, number]) {
  const base = markSize(key, anchor, ceiling);
  const fit = (value: number, reference: number) => Math.max(0.05, Math.min(reference * 2, Math.max(reference * 0.5, value)));
  return FLAT_DETECTED_KEYS.includes(key)
    ? { width: fit(measured[0], base.width), depth: fit(measured[1], base.depth), height: base.height }
    : { width: fit(measured[0], base.width), depth: base.depth, height: Math.min(fit(measured[1], base.height), ceiling) };
}
