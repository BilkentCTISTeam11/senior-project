jest.mock('expo', () => ({ requireOptionalNativeModule: jest.fn(() => null) }));

import { capabilityClass, resolveCapabilityClass } from '../capabilities';

test('uses web class C and falls back to B when the native module is unavailable or fails', () => {
  expect(resolveCapabilityClass('web', { getCapabilityClass: () => 'A' })).toBe('C');
  expect(resolveCapabilityClass('ios', null)).toBe('B');
  expect(resolveCapabilityClass('android', { getCapabilityClass: () => 'B' })).toBe('B');
  expect(resolveCapabilityClass('ios', { getCapabilityClass: () => 'A' })).toBe('A');
  expect(resolveCapabilityClass('ios', { getCapabilityClass: () => { throw Error('old client'); } })).toBe('B');
});

test('uses the safe fallback in a Jest client without the native module', () => {
  expect(capabilityClass).toBe('B');
});
