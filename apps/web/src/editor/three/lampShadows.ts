/**
 * On touch devices the lamp shadow maps are static (rendered only when asked). A model that finishes
 * loading changes what they should contain without touching the scene document, so the models say so
 * here and the lights listen.
 */
const listeners = new Set<() => void>();

export function requestLampShadowRefresh(): void {
  listeners.forEach((listener) => listener());
}

export function onLampShadowRefresh(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
