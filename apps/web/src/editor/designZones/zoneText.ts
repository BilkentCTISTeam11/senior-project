import type { TFunction } from 'i18next';
import type { MaterialRef } from '@keyif/scene-schema';
import { nicheDepthMax } from '@keyif/scene-engine';
import { materialByKey } from '../materials';
import type { ZoneNotice } from './designZones.store';

/** This editor's own notice codes (`editor.design.errors.*`); every other code is a layer issue (`editor.issues.<code>`, already in tr/en). */
const OWN = new Set(['levelRange', 'vertexCap', 'split.LINE', 'split.LINE_CROSSES_HOLE', 'split.PIECE_TOO_SMALL']);

/** A wall without a stored thickness: only the fallback of a niche text whose details carry no limit. */
const DEFAULT_NICHE_CAP_CM = Math.round(nicheDepthMax({ floorPolygon: [] }, 0) * 100);

/**
 * LV-8k: a layer issue's lengths are metres (`details.max`, `details.niche`); the texts read centimetres (`{{maxCm}}`, `{{nicheCm}}`), so the number in "a niche
 * cannot be deeper than (X cm)" is the wall's own limit (`nicheMax`), never a constant.
 */
export const layerIssueCm = (details: Record<string, unknown> | undefined): Record<string, number> => {
  const out: Record<string, number> = {};
  if (typeof details?.max === 'number') out.maxCm = Math.round(details.max * 100);
  if (typeof details?.niche === 'number') out.nicheCm = Math.round(details.niche * 100);
  return out;
};

/** The one place every renderer of `editor.issues.<layer code>` gets its text: the interpolation variables always have a value, so `{{maxCm}}` can never print literally. */
export const layerIssueText = (t: TFunction, code: string, details: Record<string, unknown> | undefined, defaultValue: string): string =>
  t(`editor.issues.${code}`, { maxCm: DEFAULT_NICHE_CAP_CM, defaultValue, ...(details ?? {}), ...layerIssueCm(details) });

export const zoneNoticeText = (t: TFunction, notice: ZoneNotice): string =>
  OWN.has(notice.code) ? t(`editor.design.errors.${notice.code}`, notice.params ?? {}) : layerIssueText(t, notice.code, notice.params, notice.code);

/** The name of a finish for the panel: its product, else its free colour, else its library material. `names` maps product id to name. */
export function finishLabel(t: TFunction, finish: MaterialRef | undefined, names: ReadonlyMap<string, string>): string {
  if (!finish) return '';
  const wanted = finish.productId;
  const named = wanted === undefined ? undefined : names.get(wanted);
  if (named) return named;
  if (finish.colorHex) return t('editor.surfaceProducts.freeColor.label', { hex: finish.colorHex.toUpperCase() });
  return t(`editor.materials.${materialByKey(finish.key).nameKey}`, { defaultValue: finish.key });
}
