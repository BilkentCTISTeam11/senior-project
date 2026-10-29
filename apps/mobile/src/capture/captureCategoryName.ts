import { captureKeyLabel, isCaptureKey, resolveCaptureKey } from '@keyif/scene-schema';
import i18n from '../i18n';
import { categoryLabel } from './categoryLabel';
import type { CaptureAttributes } from './types';

export function captureLocale(): 'tr' | 'en' {
  return i18n.language.startsWith('tr') ? 'tr' : 'en';
}

/** New records use their canonical key; legacy labels retain their translations. */
export function captureCategoryName(category: string, attributes: CaptureAttributes | undefined, locale: 'tr' | 'en', rawCategory?: string): string | null {
  category = category.trim().toLowerCase();
  if (rawCategory !== undefined) {
    return resolveCaptureKey(category) === 'unknown' && rawCategory.trim().toLowerCase() !== 'unknown'
      ? null : captureKeyLabel(category, locale);
  }
  // Legacy bare categories, including storage and unknown, retain their existing translations.
  const legacy = categoryLabel(category, attributes);
  if (legacy) return i18n.t(legacy, { lng: locale });
  // Unrecognized dotted taxonomy keys deliberately use the unknown name, not the raw-label null fallback.
  if (isCaptureKey(category) || category.includes('.') || resolveCaptureKey(category) !== 'unknown') {
    return captureKeyLabel(category, locale);
  }
  return null;
}
