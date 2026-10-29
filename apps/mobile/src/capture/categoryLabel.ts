import type { CaptureAttributes } from './types';

const categories = new Set([
  'storage', 'refrigerator', 'stove', 'bed', 'sink', 'washerdryer', 'toilet', 'bathtub',
  'oven', 'dishwasher', 'table', 'sofa', 'chair', 'fireplace', 'television', 'stairs', 'unknown',
]);

/** A translation key for known categories; null lets the UI show an unknown raw category. */
export function categoryLabel(category: string, attributes?: CaptureAttributes): string | null {
  if (category === 'sofa') {
    if (attributes?.sofaType === 'lShaped' || attributes?.sofaType === 'lShapedExtension') return 'capture.categories.lShapedSofa';
    if (attributes?.sofaType === 'singleSeat') return 'capture.categories.armchair';
  }
  if (category === 'table') {
    if (attributes?.tableType === 'coffee') return 'capture.categories.coffeeTable';
    if (attributes?.tableType === 'dining') return 'capture.categories.diningTable';
  }
  if (category === 'storage') {
    if (attributes?.storageType === 'shelf') return 'capture.categories.shelf';
    if (attributes?.storageType === 'cabinet') return 'capture.categories.cabinet';
  }
  if (category === 'chair' && attributes?.chairType === 'stool') return 'capture.categories.stool';
  return categories.has(category) ? `capture.categories.${category}` : null;
}
