import { expect, it } from 'vitest';
import { isIOSDevice, scanLink } from './scanLink';

const id = '0192f0a1-7c3e-7000-8000-000000000000';

it('builds the app capture links', () => {
  expect(scanLink('room')).toBe('renoda://rooms/capture?mode=room');
  expect(scanLink('home')).toBe('renoda://rooms/capture?mode=home');
  expect(scanLink('home', id)).toBe(`renoda://rooms/capture?mode=home&place=${id}`);
  expect(scanLink('room', 'not-an-id&mode=home')).toBe('renoda://rooms/capture?mode=room');
  expect(scanLink('room', null)).toBe('renoda://rooms/capture?mode=room');
});

it.each([
  ['Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148', 5, true],
  ['Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148', 5, true],
  ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15', 5, true],
  ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15', 0, false],
  ['Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Chrome/130.0 Mobile Safari/537.36', 5, false],
])('detects iOS for %s (touch points %d)', (userAgent, maxTouchPoints, expected) => {
  expect(isIOSDevice({ userAgent, maxTouchPoints })).toBe(expected);
});
