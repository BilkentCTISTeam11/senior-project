import { categoryLabel } from '../capture/categoryLabel';
import type { CaptureAttributes } from '../capture/types';

it.each([
  'storage', 'refrigerator', 'stove', 'bed', 'sink', 'washerdryer', 'toilet', 'bathtub',
  'oven', 'dishwasher', 'table', 'sofa', 'chair', 'fireplace', 'television', 'stairs', 'unknown',
])('localizes the %s category', (category) => {
  expect(categoryLabel(category)).toBe(`capture.categories.${category}`);
});
it.each<[string, CaptureAttributes, string]>([
  ['sofa', { sofaType: 'lShaped' }, 'lShapedSofa'],
  ['sofa', { sofaType: 'lShapedExtension' }, 'lShapedSofa'],
  ['sofa', { sofaType: 'singleSeat' }, 'armchair'],
  ['table', { tableType: 'coffee' }, 'coffeeTable'],
  ['table', { tableType: 'dining' }, 'diningTable'],
  ['storage', { storageType: 'shelf' }, 'shelf'],
  ['storage', { storageType: 'cabinet' }, 'cabinet'],
  ['chair', { chairType: 'stool' }, 'stool'],
])('prioritizes the cleaned attribute for %s: %j', (category, attributes, label) => {
  expect(categoryLabel(category, attributes)).toBe(`capture.categories.${label}`);
});
it('does not apply attributes belonging to another category', () => {
  expect(categoryLabel('bed', { sofaType: 'singleSeat' })).toBe('capture.categories.bed');
  expect(categoryLabel('sofa', { tableType: 'coffee' })).toBe('capture.categories.sofa');
});
it.each(['custom box', 'RoomPlanFutureCategory', ''])('falls back to the raw category %j in the UI', (category) => {
  expect(categoryLabel(category)).toBeNull();
});
