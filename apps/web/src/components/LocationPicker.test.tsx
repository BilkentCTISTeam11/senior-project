// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useLocationStore } from '../geo/location.store';
import { LocationPicker } from './LocationPicker';

const mocks = vi.hoisted(() => ({
  reverseGeocode: vi.fn(),
  cities: { data: ['Ankara', 'İstanbul'] as string[] | undefined, isPending: false },
}));

vi.mock('../geo/location.api', () => ({
  useAvailableCities: () => mocks.cities,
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
  mocks.cities = { data: ['Ankara', 'İstanbul'], isPending: false };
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

const trigger = () => host.querySelector<HTMLButtonElement>('button[aria-expanded]')!;
const allCities = () => host.querySelector<HTMLButtonElement>('[data-all-cities]')!;
const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 10)));

it('clears the location with "all cities", closes, and does not detect again', async () => {
  const getCurrentPosition = vi.fn();
  vi.stubGlobal('navigator', { geolocation: { getCurrentPosition } });
  useLocationStore.setState({ autoAttempted: false });
  act(() => root.render(<LocationPicker />));
  act(() => trigger().click());
  expect(allCities().getAttribute('aria-current')).toBeNull();
  act(() => allCities().click());
  expect(useLocationStore.getState()).toMatchObject({
    city: null,
    source: null,
    autoAttempted: true,
  });
  expect(trigger().getAttribute('aria-expanded')).toBe('false');
  expect(document.activeElement).toBe(trigger());

  act(() => root.unmount());
  root = createRoot(host);
  act(() => root.render(<LocationPicker />));
  await settle();
  expect(getCurrentPosition).not.toHaveBeenCalled();
  act(() => trigger().click());
  expect(allCities().getAttribute('aria-current')).toBe('true');
});

it('ignores a detection still in flight after "all cities"', async () => {
  let resolvePosition: PositionCallback = () => {};
  vi.stubGlobal('navigator', {
    geolocation: {
      getCurrentPosition: (success: PositionCallback) => {
        resolvePosition = success;
      },
    },
  });
  act(() => root.render(<LocationPicker />));
  act(() => trigger().click());
  const detectButton = [...host.querySelectorAll('button')].find(
    (button) => button.textContent?.trim() === 'location.detect',
  );
  await act(async () => detectButton!.click());
  act(() => allCities().click());
  await act(async () =>
    resolvePosition({ coords: { latitude: 39.9, longitude: 32.8 } } as GeolocationPosition),
  );
  expect(useLocationStore.getState()).toMatchObject({ city: null, source: null });
  expect(trigger().getAttribute('aria-busy')).toBe('false');
  expect(mocks.reverseGeocode).not.toHaveBeenCalled();
});

it.each([true, false])('offers "all cities" without a city list (loading: %s)', (isPending) => {
  mocks.cities = { data: undefined, isPending };
  act(() => root.render(<LocationPicker />));
  act(() => trigger().click());
  act(() => allCities().click());
  expect(useLocationStore.getState().city).toBeNull();
});

it('compact: shows and names the city without its district, and clears it', () => {
  useLocationStore.setState({ district: 'Çankaya' });
  act(() => root.render(<LocationPicker compact />));
  expect(trigger().textContent).toBe('Ankara');
  expect(trigger().getAttribute('aria-label')).toBe('location.choose: Ankara');
  act(() => trigger().click());
  act(() => allCities().click());
  expect(useLocationStore.getState().city).toBeNull();
  expect(trigger().getAttribute('aria-label')).toBe('location.choose');
});

it('two pickers on the page detect once, and a choice in the phone one beats that detection', async () => {
  let resolvePosition: PositionCallback = () => {};
  const getCurrentPosition = vi.fn((success: PositionCallback) => {
    resolvePosition = success;
  });
  vi.stubGlobal('navigator', { geolocation: { getCurrentPosition } });
  mocks.reverseGeocode.mockResolvedValue({ city: 'Ankara', district: null });
  useLocationStore.setState({ city: null, source: null, autoAttempted: false });
  act(() =>
    root.render(
      <>
        <LocationPicker />
        <div id="phone">
          <LocationPicker compact />
        </div>
      </>,
    ),
  );
  await settle();
  expect(getCurrentPosition).toHaveBeenCalledTimes(1);
  const phone = host.querySelector('#phone')!;
  act(() => phone.querySelector<HTMLButtonElement>('[aria-expanded]')!.click());
  const istanbul = [...phone.querySelectorAll('button')].find((b) => b.textContent === 'İstanbul');
  act(() => istanbul!.click());
  await act(async () =>
    resolvePosition({ coords: { latitude: 39.9, longitude: 32.8 } } as GeolocationPosition),
  );
  expect(useLocationStore.getState()).toMatchObject({ city: 'İstanbul', source: 'manual' });
});
