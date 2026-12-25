import { fireEvent, render, waitFor } from '@testing-library/react-native';
import DiscoverScreen from '../app/(tabs)/index';
import { useLocationStore } from '../location/location.store';
import i18n from '../i18n';

const mockProducts = jest.fn();
const mockSession = { status: 'authenticated' };

jest.mock('expo-router', () => ({ router: { push: jest.fn() } }));
jest.mock('../auth/session', () => ({
  useSession: (selector: (state: { status: string }) => unknown) => selector(mockSession),
}));
jest.mock('../location/LocationPicker', () => ({
  LocationPicker: () => {
    const { Text: MockText } = jest.requireActual('react-native');
    return <MockText>location-picker</MockText>;
  },
}));
const mockCities: { data: string[]; isSuccess: boolean; isError: boolean } = { data: ['Ankara'], isSuccess: true, isError: false };
jest.mock('../location/location.api', () => ({ useAvailableCities: () => mockCities }));
jest.mock('../catalog/ProductCard', () => ({ ProductCard: () => null }));
jest.mock('../catalog/catalog', () => ({
  flattenProductPages: () => [],
  useCategories: () => ({ data: [], isError: false, refetch: jest.fn() }),
  useProductsInfinite: (filters: unknown) => {
    mockProducts(filters);
    return {
      data: { pages: [{ items: [] }] },
      isPending: false,
      isError: false,
      isRefetching: false,
      isFetchingNextPage: false,
      isFetchNextPageError: false,
      hasNextPage: false,
      refetch: jest.fn(),
      fetchNextPage: jest.fn(),
    };
  },
}));

beforeAll(async () => i18n.changeLanguage('tr'));

beforeEach(() => {
  jest.clearAllMocks();
  mockSession.status = 'authenticated';
  Object.assign(mockCities, { data: ['Ankara'], isSuccess: true, isError: false });
  useLocationStore.setState({
    city: 'Ankara',
    district: null,
    source: 'manual',
    autoAttempted: true,
  });
});

it('passes the selected city to Discover products and shows the city empty state', async () => {
  const screen = await render(<DiscoverScreen />);
  expect(mockProducts).toHaveBeenLastCalledWith({ category: undefined, city: 'Ankara' });
  expect(screen.getByTestId('discover-city-filter')).toHaveTextContent(/Ankara mağazaları/);
  expect(screen.getByText('Ankara için henüz mağaza yok')).toBeTruthy();
  expect(screen.getByText('Tümünü göster')).toBeTruthy();
});

it('clears the city filter and returns the query to all products', async () => {
  const screen = await render(<DiscoverScreen />);
  fireEvent.press(screen.getByTestId('discover-city-filter'));
  await waitFor(() => expect(useLocationStore.getState().city).toBeNull());
  expect(mockProducts).toHaveBeenLastCalledWith({ category: undefined, city: undefined });
});

it('shows the whole catalogue with a note when the chosen city has no store (LOC-05)', async () => {
  useLocationStore.setState({ city: 'İzmir', source: 'auto' });
  const screen = await render(<DiscoverScreen />);
  expect(mockProducts).toHaveBeenLastCalledWith({ category: undefined, city: undefined });
  expect(screen.getByTestId('discover-no-stores-in-city')).toHaveTextContent(/İzmir için henüz mağaza yok; tüm ürünler gösteriliyor/);
  expect(screen.queryByTestId('discover-city-filter')).toBeNull();
});

it('filters by the chosen city while the city list is still loading', async () => {
  Object.assign(mockCities, { data: [], isSuccess: false, isError: false });
  const screen = await render(<DiscoverScreen />);
  expect(mockProducts).toHaveBeenLastCalledWith({ category: undefined, city: 'Ankara' });
  expect(screen.queryByTestId('discover-no-stores-in-city')).toBeNull();
});

it.each(['guest', 'authenticated'])('shows no sign-in card (%s)', async (status) => {
  mockSession.status = status;
  const screen = await render(<DiscoverScreen />);
  expect(screen.getByTestId('discover-products')).toBeTruthy();
  expect(screen.queryByText(i18n.t('auth.signIn'))).toBeNull();
  expect(screen.queryByText(/discover\.signIn/)).toBeNull();
});
