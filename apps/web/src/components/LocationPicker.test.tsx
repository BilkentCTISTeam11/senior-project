// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useLocationStore } from '../geo/location.store';
import { LocationPicker } from './LocationPicker';

const mocks = vi.hoisted(() => ({
  reverseGeocode: vi.fn(),
}));

vi.mock('../geo/location.api', () => ({
  useAvailableCities: () => ({ data: ['Ankara', 'İstanbul'], isPending: false }),
  reverseGeocode: mocks.reverseGeocode,
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  useLocationStore.setState({
    city: 'Ankara',
    district: null,
    source: 'manual',
    autoAttempted: true,
  });
  mocks.reverseGeocode.mockReset();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it('shows denied feedback and retries geolocation on every manual request', async () => {
  const getCurrentPosition = vi.fn(
    (_success: PositionCallback, error: PositionErrorCallback | null) =>
      error?.({ code: 1 } as GeolocationPositionError),
  );
  vi.stubGlobal('navigator', {
    geolocation: { getCurrentPosition },
  });

  act(() => root.render(<LocationPicker />));
  act(() => host.querySelector<HTMLButtonElement>('[aria-expanded]')!.click());

  const detectButton = [...host.querySelectorAll('button')].find(
    (button) => button.textContent?.trim() === 'location.detect',
  );
  expect(detectButton).toBeDefined();
  await act(async () => detectButton!.click());
  expect(host.textContent).toContain('location.denied');
  expect(getCurrentPosition).toHaveBeenCalledTimes(1);

  await act(async () => detectButton!.click());
  expect(getCurrentPosition).toHaveBeenCalledTimes(2);
});

it('header trigger shows a pointer cursor like the other header buttons', () => {
  act(() => root.render(<LocationPicker />));
  const trigger = host.querySelector<HTMLButtonElement>('[aria-expanded]')!;
  expect(trigger.className).toContain('cursor-pointer');
});

it('does not overwrite a manual city with a late geolocation result', async () => {
  let resolvePosition: PositionCallback = () => {};
  const getCurrentPosition = vi.fn((success: PositionCallback) => {
    resolvePosition = success;
  });
  vi.stubGlobal('navigator', {
    geolocation: { getCurrentPosition },
  });
  mocks.reverseGeocode.mockResolvedValue({ city: 'Ankara', district: null });

  act(() => root.render(<LocationPicker />));
  act(() => host.querySelector<HTMLButtonElement>('[aria-expanded]')!.click());
  const buttons = () => [...host.querySelectorAll('button')];
  const detectButton = buttons().find((button) => button.textContent?.trim() === 'location.detect');
  await act(async () => detectButton!.click());
  const istanbul = buttons().find((button) => button.textContent?.trim() === 'İstanbul');
  act(() => istanbul!.click());

  await act(async () =>
    resolvePosition({ coords: { latitude: 39.9, longitude: 32.8 } } as GeolocationPosition),
  );
  expect(useLocationStore.getState()).toMatchObject({ city: 'İstanbul', source: 'manual' });
  expect(mocks.reverseGeocode).not.toHaveBeenCalled();
});
