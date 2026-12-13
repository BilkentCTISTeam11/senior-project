jest.mock('react-native-gesture-handler', () => jest.requireActual('../test-utils/gestureMocks').gestureHandlerMock());
jest.mock('react-native-reanimated', () => jest.requireActual('../test-utils/gestureMocks').reanimatedMock());
jest.mock('react-native-worklets', () => jest.requireActual('../test-utils/gestureMocks').workletsMock());
jest.mock('../capture/HomeRoomOpenings', () => ({ HomeRoomOpenings: () => null }));
jest.mock('../capture/homeCapture.api', () => ({ useHomes: () => ({ data: [], isError: false }) }));
jest.mock('../api/serverCapabilities', () => ({ ...jest.requireActual('../api/serverCapabilities'), useServerCapability: () => false })); // P3-8a R3-8: the Rooms tab reads `/health` for the buildings row; no real request here
jest.mock('../messaging/messaging.api', () => ({ useUnreadCount: () => ({ data: { unread: 0 } }) }));
import { render } from '@testing-library/react-native';
import DiscoverScreen from '../app/(tabs)/index';
import RoomsScreen from '../app/(tabs)/rooms';
import MessagesScreen from '../app/(tabs)/messages';
import ProfileScreen from '../app/(tabs)/profile';
import i18n from '../i18n';
import { useSession } from '../auth/session';

jest.mock('expo-router', () => ({ ...jest.requireActual('expo-router'), useFocusEffect: jest.fn() }));

jest.mock('../rooms/rooms.api', () => ({ useRooms: () => ({ data: [], isError: false, isPending: false }), useDesigns: () => ({ data: [], isError: false, isPending: false }) }));

jest.mock('../api/client', () => ({ useMe: () => ({ data: undefined, isError: false }) }));
jest.mock('../location/LocationPicker', () => ({ LocationPicker: () => null }));
jest.mock('../location/location.api', () => ({ useAvailableCities: () => ({ data: [], isSuccess: true, isError: false }) }));
jest.mock('../catalog/catalog', () => ({
  ...jest.requireActual('../catalog/catalog'),
  useCategories: () => ({ data: [], isError: false }),
  useProductsInfinite: () => ({ data: { pages: [{ items: [] }] }, isPending: false, isError: false, isRefetching: false, isFetchingNextPage: false }),
}));

it('renders the Discover title as the wordmark, announced as a header named Renoda', async () => {
  useSession.setState({ status: 'guest', principal: null, accessToken: null, accessExpiresAt: null });
  const { getByRole } = await render(<DiscoverScreen />);
  expect(getByRole('header', { name: i18n.t('app.name') })).toBeTruthy();
});

it.each([
  ['gate.rooms.title', RoomsScreen],
  ['gate.messages.title', MessagesScreen],
  ['nav.profile', ProfileScreen],
])('renders the %s tab title', async (title, Component) => {
  useSession.setState({ status: 'guest', principal: null, accessToken: null, accessExpiresAt: null });
  const { getAllByText } = await render(<Component />);
  expect(getAllByText(i18n.t(title)).length).toBeGreaterThan(0);
});
