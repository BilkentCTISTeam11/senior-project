/**
 * LV-8i-1b: the tagging contract between the live editor scene and the render hand-over (`buildRenderScene`). Plain data on
 * `Object3D.userData`, set where the object is born, so the live view is unchanged. R3F overwrites `userData` with the prop value, so
 * every tag is a FRESH or FROZEN object, never one shared mutable one; a source that has own userData merges via `renderTag`'s `extra`.
 *
 * - `userData.render = 'exclude'` (+ `renderReason`): editor-only (helpers, handles, outlines, lines, labels, pick boxes, leaving
 *   duplicates; S1-03a retired the shell's shadow stand-ins and their `shadow-caster` reason). The whole subtree is dropped from the render scene.
 * - `userData.render = 'keep'`: drawn in the render, but the live view may hide or fade it (shell fade, item fade, ceiling fade,
 *   occlusion hide). The hand-over forces it visible and restores its materials' resting opacity.
 * - Material resting state (read by the hand-over; materials are never tagged `render`):
 *   `userData.base` / `transitionBase` (shell and opening parts), `userData.renderRest = { opacity }` (fade-driven surfaces that carry no
 *   base), `userData.itemOpacity` / `itemTransparent` / `itemDepthWrite` (written by `applyItemFade`), `userData.renderOriginal =
 *   { metalness, envMapIntensity }` (written before `applyEditorMaterial` mutates a material).
 */

export const RENDER_EXCLUDE_REASONS = [
  'sky-card',
  'line',
  'label',
  'outline',
  'door-arc',
  'hole-preview',
  'pick-box',
  'proxy-box',
  'handle',
  'sun-handle',
  'spacing',
  'selection',
  'leaving',
  'helper',
  // S1-03b: the fixtures' glow halos (`FixtureHalos`) and a switched-off lamp's light disc (mounted, drawing nothing): the render lights
  // its lamps itself.
  'glow-halo',
] as const;
export type RenderExcludeReason = (typeof RENDER_EXCLUDE_REASONS)[number];

export type RenderTag = 'exclude' | 'keep';
export type RenderUserData = Readonly<Record<string, unknown>>;

const EXCLUDE = new Map<RenderExcludeReason, RenderUserData>(
  RENDER_EXCLUDE_REASONS.map((reason) => [reason, Object.freeze({ render: 'exclude', renderReason: reason })]),
);
const KEEP: RenderUserData = Object.freeze({ render: 'keep' });

/** LV-8i: the props of an editor-only object: `<mesh {...renderExclude('pick-box')} />`. Frozen and shared: R3F sees one stable value. */
export function renderExclude(reason: RenderExcludeReason): { userData: RenderUserData } {
  return { userData: EXCLUDE.get(reason)! };
}

/** LV-8i: the props of an object the live view may hide or fade but the render draws: `<group {...renderKeep()} />`. */
export function renderKeep(): { userData: RenderUserData } {
  return { userData: KEEP };
}

/** LV-8i: the tag merged into a source's own userData (a fresh object; memoise it where the source re-renders). */
export function renderTag(tag: RenderTag, extra: Record<string, unknown> = {}, reason?: RenderExcludeReason): Record<string, unknown> {
  return { ...extra, render: tag, ...(tag === 'exclude' && reason ? { renderReason: reason } : {}) };
}

export const renderTagOf = (object: { userData?: Record<string, unknown> }): RenderTag | undefined => {
  const tag = object.userData?.render;
  return tag === 'exclude' || tag === 'keep' ? tag : undefined;
};
export const renderReasonOf = (object: { userData?: Record<string, unknown> }): string =>
  typeof object.userData?.renderReason === 'string' ? object.userData.renderReason : 'untyped';

/**
 * S7-07d: an object of the render scene whose live colour write is closed by the lamp-glow gate (lighting is shown only in the
 * bake): a switched-on lamp's flush disc before a bake is applied. The render keeps it (a lamp emitter, `renderFromBasic`); the live
 * lint excuses its `colorWrite = false` (the render clone writes colour). Frozen and shared.
 */
export const GATED_GLOW_TAG: RenderUserData = Object.freeze({ gatedGlow: true });
export const isGatedGlow = (object: { userData?: Record<string, unknown> }): boolean => object.userData?.gatedGlow === true;

/** LV-8i: a material's resting opacity for the hand-over, or undefined when nothing was stored (leave it as it is). */
export function restOpacityOf(userData: Record<string, unknown>): number | undefined {
  const rest = userData.renderRest;
  if (rest && typeof rest === 'object' && typeof (rest as { opacity?: unknown }).opacity === 'number') return (rest as { opacity: number }).opacity;
  for (const key of ['itemOpacity', 'transitionBase', 'base'] as const) {
    const value = userData[key];
    if (typeof value === 'number' && Number.isFinite(value)) return value;
  }
  return undefined;
}

/** LV-8i: the item id of a placed-item root group (`placed-item-<id>`), or undefined. */
export const PLACED_ITEM_PREFIX = 'placed-item-';
export const placedItemIdOf = (object: { name: string }): string | undefined => (object.name.startsWith(PLACED_ITEM_PREFIX) ? object.name.slice(PLACED_ITEM_PREFIX.length) : undefined);
/** LV-8i: the captured-object id of a captured wrapper group (`captured-group-<id>`), or undefined. */
export const CAPTURED_GROUP_PREFIX = 'captured-group-';
export const capturedIdOf = (object: { name: string }): string | undefined => (object.name.startsWith(CAPTURED_GROUP_PREFIX) ? object.name.slice(CAPTURED_GROUP_PREFIX.length) : undefined);
