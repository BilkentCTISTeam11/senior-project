import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { ApiError, type Design, type Room } from '@keyif/api-client';
import { router, useLocalSearchParams } from 'expo-router';
import PlaceProduct from '../app/product/[slug]/place';
import NewRoom from '../app/rooms/new';
import Templates from '../app/rooms/templates';
import ProductScreen from '../app/product/[slug]';
import { useSession } from '../auth/session';
import i18n from '../i18n';
import { groupDesignsByRoom } from '../rooms/placement';
import { createDesign, createFromTemplate, useRooms, useDesigns } from '../rooms/rooms.api';
import { useProduct } from '../catalog/queries';

jest.mock('expo-router', () => ({ router: { push: jest.fn(), replace: jest.fn(), back: jest.fn() }, useLocalSearchParams: jest.fn(() => ({ slug: 'chair' })), Redirect: () => null }));
jest.mock('expo-web-browser', () => ({ openBrowserAsync: jest.fn() }));
jest.mock('../catalog/CreditLines', () => ({ ProductCreditsSection: () => null }));
jest.mock('../catalog/queries', () => ({ useProduct: jest.fn() }));
jest.mock('../catalog/favorites', () => ({ useFavoriteIds: () => ({ data: [] }), useToggleFavorite: () => ({ mutate: jest.fn() }) }));
jest.mock('../catalog/searchState', () => ({ cardFromDetail: jest.fn(), recordRecentlyViewed: jest.fn() }));
jest.mock('../api/client', () => ({ useMe: () => ({ data: { entitlements: { rooms: { used: 0, limit: 1 } } } }) }));
jest.mock('../rooms/TemplateOutline', () => ({ TemplateOutline: () => null }));
jest.mock('../rooms/rooms.api', () => ({ useRooms: jest.fn(), useDesigns: jest.fn(), createDesign: jest.fn(), createFromTemplate: jest.fn(), useTemplates: () => ({ data: [{ id: 'template', name: 'Bedroom', templateKey: 'bedroom-small', document: { floorPolygon: [[0, 0], [4, 0], [4, 4], [0, 4]] } }] }) }));
const id = '0192f0a1-7c3e-7000-8000-000000000000';
const room = { id: 'room', name: 'Bedroom' } as Room;
const design = { id: 'design', roomId: 'room', name: 'Saved design', version: 3, updatedAt: '2026-09-30T00:00:00Z' } as Design;
const renderScreen = (element: React.ReactNode) => render(<SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, right: 0, bottom: 0, left: 0 } }}>{element}</SafeAreaProvider>);
beforeAll(async () => { await i18n.changeLanguage('en'); });
beforeEach(() => {
  jest.clearAllMocks(); useSession.setState({ status: 'authenticated' });
  (useLocalSearchParams as jest.Mock).mockReturnValue({ slug: 'chair', place: id });
  (useProduct as jest.Mock).mockReturnValue({ data: { id, slug: 'chair', name: 'Chair', price: 100, currency: 'TRY', asset: { glbUrl: '/chair.glb' }, images: [], variants: [], width: 1, depth: 1, height: 1, vendor: { slug: 'vendor', companyName: 'Vendor', locations: [] }, colours: [], materials: [], styleTags: [], otherFromVendor: [] } });
  (useRooms as jest.Mock).mockReturnValue({ data: [room] });
  (useDesigns as jest.Mock).mockReturnValue({ data: [design] });
  (createDesign as jest.Mock).mockResolvedValue(design);
  (createFromTemplate as jest.Mock).mockResolvedValue(room);
});
test('groups designs by room, newest first, including rooms without designs', () => {
  const rooms = [room, { id: 'empty' } as Room];
  const older = { ...design, id: 'old', updatedAt: '2026-01-01' };
  const input = [older, design, { ...design, roomId: 'orphan' }];
  expect(groupDesignsByRoom(rooms, input).map(({ designs }) => designs.map((d) => d.id))).toEqual([['design', 'old'], []]);
  expect(input[0]).toBe(older);
});
test('saved design opens the editor with the product UUID', async () => {
  const screen = await renderScreen(<PlaceProduct />);
  expect(screen.getByText('Choose where to place Chair')).toBeTruthy();
  expect(screen.getByText('Saved design')).toBeTruthy();
  await fireEvent.press(screen.getByTestId('place-design-design'));
  expect(router.push).toHaveBeenCalledWith(`/editor/design?place=${id}`);
});
test('a room without designs creates one and quota failures open plans', async () => {
  (useDesigns as jest.Mock).mockReturnValue({ data: [] });
  (createDesign as jest.Mock).mockRejectedValueOnce(new ApiError(403, 'QUOTA_EXCEEDED', 'quota'));
  const screen = await renderScreen(<PlaceProduct />);
  await fireEvent.press(screen.getByTestId('place-room-room'));
  await waitFor(() => expect(router.push).toHaveBeenCalledWith('/plans?reason=quota'));
  await fireEvent.press(screen.getByTestId('place-room-room'));
  await waitFor(() => expect(router.push).toHaveBeenCalledWith(`/editor/design?place=${id}`));
  expect(createDesign).toHaveBeenCalledWith('room', 'Bedroom');
});
test('no rooms forwards place into room creation', async () => {
  (useRooms as jest.Mock).mockReturnValue({ data: [] });
  const screen = await renderScreen(<PlaceProduct />);
  await fireEvent.press(screen.getByTestId('place-create-room'));
  expect(router.push).toHaveBeenCalledWith(`/rooms/new?place=${id}`);
});
test('new room forwards place to both creation routes', async () => {
  const screen = await renderScreen(<NewRoom />);
  await fireEvent.press(screen.getByTestId('rooms-new-build'));
  expect(router.push).toHaveBeenCalledWith(`/rooms/configurator?place=${id}`);
  await fireEvent.press(screen.getByTestId('rooms-new-template'));
  expect(router.replace).toHaveBeenCalledWith(`/rooms/templates?place=${id}`);
});
test('template creation opens the editor with newRoom (CV2-16c2) and forwards place', async () => {
  const screen = await renderScreen(<Templates />);
  await fireEvent.press(screen.getByTestId('room-template-bedroom-small'));
  await fireEvent.press(screen.getByTestId('rooms-template-use'));
  await waitFor(() => expect(router.replace).toHaveBeenCalledWith(`/editor/design?newRoom=1&place=${id}`));
});
test('product without a model hides placement and guests return to the product after authentication', async () => {
  const noModel = { ...(useProduct as jest.Mock)().data, asset: null };
  (useProduct as jest.Mock).mockReturnValueOnce({ data: noModel });
  const screen = await renderScreen(<ProductScreen />);
  expect(screen.queryByTestId('place-in-saved-room')).toBeNull();
  await act(() => useSession.setState({ status: 'guest' }));
  await screen.rerender(<SafeAreaProvider><ProductScreen /></SafeAreaProvider>);
  await fireEvent.press(screen.getByTestId('place-in-saved-room'));
  expect(router.push).toHaveBeenCalledWith({ pathname: '/auth/gate', params: { feature: 'rooms', returnTo: '/product/chair' } });
});
