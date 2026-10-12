import { roomPlanBaseKey, type RoomPlanAttributes } from '@keyif/scene-schema';
import { captureCategoryName, captureLocale } from '../capture/captureCategoryName';
import { categoryLabel } from '../capture/categoryLabel';
import type { CaptureAttributes } from '../capture/types';
import i18n from '../i18n';

// Compiled by mobile tsc as well as executed by Jest. No cast or index signature is needed.
const asRoomPlanAttributes = (attributes: CaptureAttributes): RoomPlanAttributes => attributes;

it('accepts the mobile attribute shape directly in the shared RoomPlan mapping', () => {
  const attrs: CaptureAttributes = { chairType: 'stool', chairLegType: 'star' };
  expect(roomPlanBaseKey('chair', asRoomPlanAttributes(attrs))).toBe('seating.stool');
});
it.each(['tr', 'en'] as const)('names registry keys in %s without changing the app language', (locale) => {
  const previousLanguage = i18n.language;
  expect(captureCategoryName('seating.corner_sofa', undefined, locale)).toBe(locale === 'tr' ? 'Köşe koltuk' : 'Corner sofa');
  expect(captureCategoryName('lighting', undefined, locale)).toBe(locale === 'tr' ? 'Aydınlatma' : 'Light');
  expect(captureCategoryName('surfaces.floor.future', undefined, locale)).toBe(locale === 'tr' ? 'Zemin' : 'Floor');
  expect(i18n.language).toBe(previousLanguage);
});
it.each(['tr', 'en'] as const)('retains every legacy name in %s, including bare storage and unknown', (locale) => {
  for (const category of [
    'storage', 'refrigerator', 'stove', 'bed', 'sink', 'washerdryer', 'toilet', 'bathtub',
    'oven', 'dishwasher', 'table', 'sofa', 'chair', 'fireplace', 'television', 'stairs', 'unknown',
  ]) {
    expect(captureCategoryName(category, undefined, locale)).toBe(i18n.t(categoryLabel(category)!, { lng: locale }));
  }
  expect(captureCategoryName('storage', { storageType: 'shelf' }, locale)).toBe(i18n.t('capture.categories.shelf', { lng: locale }));
  expect(captureCategoryName('sofa', { sofaType: 'lShapedExtension' }, locale)).toBe(i18n.t('capture.categories.lShapedSofa', { lng: locale }));
});
it('keeps unknown raw categories available to the existing UI fallback', () => {
  expect(captureCategoryName('custom box', undefined, 'en')).toBeNull();
  expect(captureCategoryName('RoomPlanFutureCategory', undefined, 'en')).toBeNull();
  expect(captureCategoryName('', undefined, 'tr')).toBeNull();
});

it.each(['tr', 'en'] as const)('deliberately names unrecognized dotted taxonomy keys as unknown in %s', (locale) => {
  expect(captureCategoryName('foo.bar', undefined, locale)).toBe(locale === 'tr' ? 'Bilinmeyen eşya' : 'Unknown item');
  expect(captureCategoryName(' FOO.BAR ', undefined, locale)).toBe(locale === 'tr' ? 'Bilinmeyen eşya' : 'Unknown item');
});
it('normalizes registry and legacy input while preserving legacy attribute names', () => {
  expect(captureCategoryName(' SEATING.SOFA ', undefined, 'en')).toBe('Sofa');
  expect(captureCategoryName(' STORAGE ', { storageType: 'shelf' }, 'en')).toBe(i18n.t('capture.categories.shelf', { lng: 'en' }));
  expect(captureCategoryName(' SOFA ', { sofaType: 'lShaped' }, 'tr')).toBe(i18n.t('capture.categories.lShapedSofa', { lng: 'tr' }));
});

it.each(['tr', 'en'] as const)('new keys ignore stale local attributes in %s; unknown falls back to raw', (locale) => {
  expect(captureCategoryName('storage', { storageType: 'shelf' }, locale, 'storage')).toBe(locale === 'tr' ? 'Depolama' : 'Storage');
  expect(captureCategoryName('storage.shelf', { storageType: 'cabinet' }, locale, 'storage')).toBe(locale === 'tr' ? 'Raf' : 'Shelving unit');
  expect(captureCategoryName('unknown', undefined, locale, 'future_label')).toBeNull();
  expect(captureCategoryName('unknown', undefined, locale, 'unknown')).toBe(locale === 'tr' ? 'Bilinmeyen eşya' : 'Unknown item');
});

it.each(['tr', 'en'] as const)('selects the capture locale from the app language: %s', async (locale) => {
  const previousLanguage = i18n.language;
  try {
    await i18n.changeLanguage(locale);
    expect(captureLocale()).toBe(locale);
  } finally { await i18n.changeLanguage(previousLanguage); }
});
