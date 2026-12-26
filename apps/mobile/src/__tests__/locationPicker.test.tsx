import { fireEvent, render, waitFor } from '@testing-library/react-native';
import * as ExpoLocation from 'expo-location';
import { client } from '../api/client';
import { LocationPicker } from '../location/LocationPicker';
import { useLocationStore } from '../location/location.store';
import i18n from '../i18n';

jest.mock(
  'expo-location',
  () => ({
    Accuracy: { Balanced: 3 },
    PermissionStatus: { GRANTED: 'granted', DENIED: 'denied' },
    requestForegroundPermissionsAsync: jest.fn(),
    hasServicesEnabledAsync: jest.fn(),
    getCurrentPositionAsync: jest.fn(),
  }),
  { virtual: true },
);
jest.mock('../api/client', () => ({ client: { GET: jest.fn() } }));
jest.mock('../catalog/queries', () => ({
  useMapLocations: () => ({
    data: [{ city: 'Ankara' }, { city: 'İstanbul' }],
    isPending: false,
    isError: false,
  }),
}));

const permission = jest.mocked(ExpoLocation.requestForegroundPermissionsAsync);
const services = jest.mocked(ExpoLocation.hasServicesEnabledAsync);
const currentPosition = jest.mocked(ExpoLocation.getCurrentPositionAsync);
const get = jest.mocked(client.GET);

beforeAll(async () => i18n.changeLanguage('tr'));

beforeEach(() => {
  jest.clearAllMocks();
  useLocationStore.setState({
    city: 'İstanbul',
    district: null,
    source: 'manual',
    autoAttempted: true,
  });
});

it('sets the resolved city after foreground permission is granted', async () => {
  permission.mockResolvedValue({ status: ExpoLocation.PermissionStatus.GRANTED } as never);
  services.mockResolvedValue(true);
  currentPosition.mockResolvedValue({ coords: { latitude: 39.8687, longitude: 32.7483 } } as never);
  get.mockResolvedValue({
    data: { city: 'Ankara', district: null },
    response: new Response(null, { status: 200 }),
  } as never);

  const screen = await render(<LocationPicker />);
  await fireEvent.press(screen.getByTestId('location-picker-trigger'));
  await fireEvent.press(await screen.findByTestId('location-detect'));

  await waitFor(() =>
    expect(useLocationStore.getState()).toMatchObject({ city: 'Ankara', source: 'auto' }),
  );
  expect(get).toHaveBeenCalledWith('/api/v1/geo/reverse', {
    params: { query: { lat: '39.8687', lng: '32.7483' } },
  });
});

it('shows denied feedback and requests permission again on every manual attempt', async () => {
  permission.mockResolvedValue({ status: ExpoLocation.PermissionStatus.DENIED } as never);
  const screen = await render(<LocationPicker />);
  await fireEvent.press(screen.getByTestId('location-picker-trigger'));
  await fireEvent.press(await screen.findByTestId('location-detect'));
  expect(await screen.findByText(/Konum izni reddedildi/)).toBeTruthy();
  await fireEvent.press(screen.getByTestId('location-detect'));
  await waitFor(() => expect(permission).toHaveBeenCalledTimes(2));
});

it('opens the picker with feedback when automatic detection fails', async () => {
  useLocationStore.setState({ city: null, district: null, source: null, autoAttempted: false });
  permission.mockResolvedValue({ status: ExpoLocation.PermissionStatus.DENIED } as never);

  const screen = await render(<LocationPicker />);

  expect(await screen.findByText(/Konum izni reddedildi/)).toBeTruthy();
  expect(screen.getByTestId('location-picker-sheet')).toBeTruthy();
  expect(permission).toHaveBeenCalledTimes(1);
});

it('clears the location with "Tüm şehirler", closes, and does not detect again', async () => {
  useLocationStore.setState({ autoAttempted: false });
  const screen = await render(<LocationPicker />);
  await fireEvent.press(screen.getByTestId('location-picker-trigger'));
  expect(screen.getByRole('button', { name: 'Tüm şehirler' }).props.accessibilityState).toMatchObject({ selected: false });
  await fireEvent.press(screen.getByRole('button', { name: 'Tüm şehirler' }));
  expect(useLocationStore.getState()).toMatchObject({ city: null, source: null, autoAttempted: true });
  expect(screen.queryByTestId('location-picker-sheet')).toBeNull();
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(permission).not.toHaveBeenCalled();
});

it('ignores a detection still in flight after "Tüm şehirler"', async () => {
  let grant: (value: never) => void = () => {};
  permission.mockReturnValue(new Promise((resolve) => { grant = resolve; }) as never);
  services.mockResolvedValue(true);
  currentPosition.mockResolvedValue({ coords: { latitude: 39.8687, longitude: 32.7483 } } as never);
  get.mockResolvedValue({ data: { city: 'Ankara', district: null }, response: new Response(null, { status: 200 }) } as never);
  const screen = await render(<LocationPicker />);
  await fireEvent.press(screen.getByTestId('location-picker-trigger'));
  await fireEvent.press(screen.getByTestId('location-detect'));
  await fireEvent.press(screen.getByRole('button', { name: 'Tüm şehirler' }));
  grant({ status: ExpoLocation.PermissionStatus.GRANTED } as never);
  await waitFor(() => expect(get).toHaveBeenCalled());
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(useLocationStore.getState()).toMatchObject({ city: null, source: null });
});
