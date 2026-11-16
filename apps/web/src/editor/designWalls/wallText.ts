import type { TFunction } from 'i18next';
import type { ZoneNotice } from '../designZones/designZones.store';
import { zoneNoticeText } from '../designZones/zoneText';

/** This editor's own notice codes (`editor.design.errors.*`); every other code is a layer issue (`editor.issues.<code>`, in tr/en). */
const OWN = new Set(['shape', 'liningRange', 'nicheRange', 'wallTooShort', 'thicknessRange', 'depthRange', 'baseRange', 'heightRange']);

export const wallNoticeText = (t: TFunction, notice: ZoneNotice): string =>
  OWN.has(notice.code) ? t(`editor.design.errors.${notice.code}`, notice.params ?? {}) : zoneNoticeText(t, notice);
