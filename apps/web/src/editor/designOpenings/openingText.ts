import type { TFunction } from 'i18next';
import type { ZoneNotice } from '../designZones/designZones.store';
import { layerIssueText } from '../designZones/zoneText';

/** This editor's own notice codes (`editor.design.errors.*`); every other code is a layer issue (`editor.issues.<code>`, in tr/en). */
const OWN = new Set(['skylightRange', 'skylightWell', 'skylightSplay']);

export const openingNoticeText = (t: TFunction, notice: ZoneNotice): string =>
  OWN.has(notice.code) ? t(`editor.design.errors.${notice.code}`, notice.params ?? {}) : layerIssueText(t, notice.code, notice.params, notice.code);
