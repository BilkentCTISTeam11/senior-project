import { useMemo } from 'react';
import { renderTag, type RenderExcludeReason, type RenderTag } from './renderTags';

/**
 * LV-8i: a render tag as a STABLE, per-instance, MUTABLE `userData` prop. `renderExclude()` / `renderKeep()` hand out frozen shared objects,
 * which is right for the shell but not for anything under a placed item: `applyItemFade` writes `userData.itemRaycast` on every mesh of
 * the item (a frozen object would throw) and R3F would overwrite a fresh object on each render (losing that write).
 */
export function useRenderTag(tag: RenderTag, reason?: RenderExcludeReason): { userData: Record<string, unknown> } {
  const userData = useMemo(() => renderTag(tag, {}, reason), [tag, reason]);
  return { userData };
}
