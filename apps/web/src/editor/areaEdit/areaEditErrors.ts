import type { TFunction } from 'i18next';
import type { AreaKind } from '../sheets/areaListDraft';

/**
 * The text of an engine / validator code. Codes introduced by LV-8b (AREA_TOO_SMALL, NOT_DRAGGABLE, VERTEX_MIN, VERTEX_MAX,
 * HANDLE_INVALID, AREA_NOT_FOUND, CONVERT_*) live under `editor.areaEdit.errors`; the 8a codes (`*_SPLIT_INVALID`,
 * `*_POLYGON_INVALID`, overlap, ...) keep their `editor.raisedArea.errors` / `editor.ceilingArea.errors` text.
 */
export function issueText(t: TFunction, code: string, kind: AreaKind | null, message?: string): string {
  const area = t(`editor.${kind === 'ceiling' ? 'ceilingArea' : 'raisedArea'}.errors.${code}`, { defaultValue: message ?? code });
  return t(`editor.areaEdit.errors.${code}`, { defaultValue: area });
}
