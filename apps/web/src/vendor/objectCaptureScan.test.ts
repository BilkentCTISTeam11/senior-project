import { expect, it } from 'vitest';
import { objectCaptureScanShown } from './objectCaptureScan';

it('OC-19: the phone scan buttons are off unless the build flag is exactly 1', () => {
  for (const flag of [undefined, '', '0', 'true', 'on', 1]) expect(objectCaptureScanShown(flag)).toBe(false);
  expect(objectCaptureScanShown('1')).toBe(true);
});
