import type { TFunction } from 'i18next';
import type { MaterialRef } from '@keyif/scene-schema';
import { materialByKey } from '../materials';
import type { ZoneNotice } from './designZones.store';

/** This editor's own notice codes (`editor.design.errors.*`); every other code is a layer issue (`editor.issues.<code>`, already in tr/en). */
const OWN = new Set(['levelRange', 'vertexCap', 'split.LINE', 'split.LINE_CROSSES_HOLE', 'split.PIECE_TOO_SMALL']);

export const zoneNoticeText = (t: TFunction, notice: ZoneNotice): string =>
  OWN.has(notice.code) ? t(`editor.design.errors.${notice.code}`, notice.params ?? {}) : t(`editor.issues.${notice.code}`, { defaultValue: notice.code });

/** The name of a finish for the panel: its product, else its free colour, else its library material. `names` maps product id to name. */
export function finishLabel(t: TFunction, finish: MaterialRef | undefined, names: ReadonlyMap<string, string>): string {
  if (!finish) return '';
  const wanted = finish.productId;
  const named = wanted === undefined ? undefined : names.get(wanted);
  if (named) return named;
  if (finish.colorHex) return t('editor.surfaceProducts.freeColor.label', { hex: finish.colorHex.toUpperCase() });
  return t(`editor.materials.${materialByKey(finish.key).nameKey}`, { defaultValue: finish.key });
}
