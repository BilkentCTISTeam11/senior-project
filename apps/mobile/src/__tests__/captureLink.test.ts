import type { ExpoConfig } from 'expo/config';
import { captureLinkMode, captureReturnTo } from '../capture/captureLink';

const PLACE = '11111111-1111-4111-8111-111111111111';

it.each([
  ['home', 'home'], [' home ', 'home'], [['home', 'room'], 'home'],
  ['room', 'room'], ['Home', 'room'], ['homes', 'room'], [['room', 'home'], 'room'], [undefined, 'room'], [1, 'room'],
])('reads mode %j as %s', (value, expected) => {
  expect(captureLinkMode(value)).toBe(expected);
});

it('keeps the link\'s home mode and a valid place in the guest returnTo', () => {
  expect(captureReturnTo('home', undefined)).toBe('/rooms/capture?mode=home');
  expect(captureReturnTo(['home'], PLACE)).toBe(`/rooms/capture?mode=home&place=${PLACE}`);
  expect(captureReturnTo('room', PLACE)).toBe(`/rooms/capture?place=${PLACE}`);
  expect(captureReturnTo('home', 'evil&returnTo=//x')).toBe('/rooms/capture?mode=home');
  expect(captureReturnTo(undefined, undefined)).toBe('/rooms/capture');
});

it('registers renoda first and keeps keyif as a legacy scheme', () => {
  expect(jest.requireActual<{ default: ExpoConfig }>('../../app.config').default.scheme).toEqual(['renoda', 'keyif']);
});
