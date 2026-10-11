import { captureKeyLabel, isCaptureKey, resolveCaptureKey } from '@keyif/scene-schema';
import i18n from '../i18n';
import { categoryLabel } from './categoryLabel';
import type { CaptureAttributes } from './types';

/** Display name for future taxonomy consumers; current screens keep categoryLabel's i18n-key path. */
export function captureCategoryName(category: string, attributes: CaptureAttributes | undefined, locale: 'tr' | 'en'): string | null {
  category = category.trim().toLowerCase();
  // Legacy bare categories, including storage and unknown, retain their existing translations.
  const legacy = categoryLabel(category, attributes);
  if (legacy) return i18n.t(legacy, { lng: locale });
  // Unrecognized dotted taxonomy keys deliberately use the unknown name, not the raw-label null fallback.
  if (isCaptureKey(category) || category.includes('.') || resolveCaptureKey(category) !== 'unknown') {
    return captureKeyLabel(category, locale);
  }
  return null;
}
