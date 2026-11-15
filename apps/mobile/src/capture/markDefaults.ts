import { CAPTURE_REGISTRY, captureKeyLabel, foldCaptureText, searchCaptureKeys } from '@keyif/scene-schema';
// M9-7b: the size tables live in scene-schema (apply-side hints read the same bounds); re-exported unchanged.
export { detectedMarkSize, FLAT_DETECTED_KEYS, markSize } from '@keyif/scene-schema';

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
