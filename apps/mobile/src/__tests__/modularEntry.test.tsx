import { act, fireEvent, render } from '@testing-library/react-native';
import { router, useLocalSearchParams } from 'expo-router';
import type * as ReactNative from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import type { WebViewProps } from 'react-native-webview';
import PlaceProduct from '../app/product/[slug]/place';
import { COMPOSE_PARAM_MAX } from '@keyif/scene-schema';
import ConfigureProduct from '../app/product/[slug]/configure';
import ProductScreen from '../app/product/[slug]';
import { useProduct } from '../catalog/queries';
import { WEB_URL } from '../config';
import { editorUrl, mapWebPathToRoute, newRoomEditorSearch } from '../editor/bridge';
import i18n from '../i18n';
import { aiConfiguratorPath, placementSearch, placeReturnTo } from '../rooms/placement';
import { safeReturnTo } from '../auth/returnTo';
import { configureUrl } from '../product/configure';

jest.mock('expo-router', () => ({ router: { push: jest.fn(), replace: jest.fn(), back: jest.fn() }, useLocalSearchParams: jest.fn(), Redirect: () => null }));
jest.mock('expo-web-browser', () => ({ openBrowserAsync: jest.fn() }));
jest.mock('react-native-webview', () => {
  const { View } = jest.requireActual('react-native') as typeof ReactNative;
  return { WebView: (props: WebViewProps) => <View testID="product-configure-webview" {...props} /> };
});
jest.mock('../api/client', () => ({ useMe: () => ({ data: { entitlements: { rooms: { used: 0, limit: 1 } } } }) }));
jest.mock('../auth/session', () => ({ useSession: (select: (state: { status: string }) => unknown) => select({ status: 'authenticated' }) }));
jest.mock('../rooms/rooms.api', () => ({ useRooms: () => ({ data: [{ id: 'r', name: 'Room' }] }), useDesigns: () => ({ data: [] }), createDesign: jest.fn() }));
jest.mock('../catalog/CreditLines', () => ({ ProductCreditsSection: () => null }));
jest.mock('../catalog/queries', () => ({ useProduct: jest.fn() }));
jest.mock('../catalog/favorites', () => ({ useFavoriteIds: () => ({ data: [] }), useToggleFavorite: () => ({ mutate: jest.fn() }) }));
jest.mock('../catalog/searchState', () => ({ cardFromDetail: jest.fn(), recordRecentlyViewed: jest.fn() }));

const id = '0192f0a1-7c3e-7000-8000-000000000000';
const draft = 'v1.abc~def';
const enc = encodeURIComponent(draft);
const baseProduct = { id, slug: 'bagley', name: 'Bagley', price: 100, currency: 'TRY', asset: { glbUrl: '/a.glb' }, images: [], variants: [], width: 1, depth: 1, height: 1, vendor: { slug: 'v', companyName: 'V', locations: [] }, colours: [], materials: [], styleTags: [], otherFromVendor: [] };
const modular = { systemId: id, slug: 'bagley-sofa', name: 'Bagley' };
const wrap = (element: React.ReactNode) => <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, right: 0, bottom: 0, left: 0 } }}>{element}</SafeAreaProvider>;
beforeAll(async () => { await i18n.changeLanguage('en'); });
beforeEach(() => { jest.clearAllMocks(); (useLocalSearchParams as jest.Mock).mockReturnValue({ slug: 'bagley' }); });

describe('mapWebPathToRoute /rooms', () => {
  it('maps place + compose to placeCompose', () => {
    expect(mapWebPathToRoute(`/rooms?place=${id}&compose=${enc}`)).toEqual({ kind: 'placeCompose', productId: id, compose: draft });
  });
  it('rejects a bad UUID, a missing or over-long compose', () => {
    expect(mapWebPathToRoute(`/rooms?place=nope&compose=${enc}`)).toEqual({ kind: 'close' });
    expect(mapWebPathToRoute(`/rooms?place=${id}&compose=${'a'.repeat(COMPOSE_PARAM_MAX + 1)}`)).toEqual({ kind: 'close' });
    expect(mapWebPathToRoute(`/rooms?place=${id}&compose=${'a'.repeat(COMPOSE_PARAM_MAX)}`).kind).toBe('placeCompose');
    // the cap applies after URL-decoding
    expect(mapWebPathToRoute(`/rooms?place=${id}&compose=${encodeURIComponent('~'.repeat(COMPOSE_PARAM_MAX + 1))}`)).toEqual({ kind: 'close' });
  });
  it('keeps plain /rooms and place-only as close', () => {
    expect(mapWebPathToRoute('/rooms')).toEqual({ kind: 'close' });
    expect(mapWebPathToRoute(`/rooms?place=${id}`)).toEqual({ kind: 'close' });
    expect(mapWebPathToRoute(`/rooms?place=${id}&compose=`)).toEqual({ kind: 'close' });
  });
});

describe('compose threading', () => {
  it('editorUrl carries an encoded compose only with a valid place', () => {
    expect(editorUrl('https://w.test', 'd1', { perf: false, place: id, compose: draft })).toBe(`https://w.test/editor/d1?perf=0&place=${id}&compose=${enc}`);
    expect(editorUrl('https://w.test', 'd1', { perf: false, compose: draft })).toBe('https://w.test/editor/d1?perf=0');
    expect(editorUrl('https://w.test', 'd1', { perf: false, place: id, compose: 'a'.repeat(COMPOSE_PARAM_MAX + 1) })).toBe(`https://w.test/editor/d1?perf=0&place=${id}`);
  });
  it('placementSearch carries compose through all five new-room branches', () => {
    const search = `?place=${id}&compose=${enc}`;
    expect(placementSearch(id, draft)).toBe(search);
    expect(placementSearch(id)).toBe(`?place=${id}`);
    expect(placementSearch(undefined, draft)).toBe('');
    expect(`/rooms/new${placementSearch(id, draft)}`).toBe(`/rooms/new${search}`);
    expect(`/rooms/configurator${placementSearch(id, draft)}`).toBe(`/rooms/configurator${search}`);
    expect(`/rooms/templates${placementSearch(id, draft)}`).toBe(`/rooms/templates${search}`);
    expect(`/rooms/capture${placementSearch(id, draft)}`).toBe(`/rooms/capture${search}`);
    expect(aiConfiguratorPath(id, draft)).toBe(`/rooms/configurator?ai=1&place=${id}&compose=${enc}`);
    expect(newRoomEditorSearch(id, draft)).toBe(`?newRoom=1&place=${id}&compose=${enc}`);
  });
  it('guest returnTo round-trips compose and drops an over-long one', () => {
    const returnTo = placeReturnTo('bagley', draft);
    expect(returnTo).toBe(`/product/bagley/place?compose=${enc}`);
    const params = new URLSearchParams({ returnTo }).get('returnTo');
    const back = new URL(`http://x${safeReturnTo(params)}`);
    expect(back.pathname).toBe('/product/bagley/place');
    expect(back.searchParams.get('compose')).toBe(draft);
    expect(placeReturnTo('bagley', 'a'.repeat(COMPOSE_PARAM_MAX + 1))).toBe('/product/bagley');
  });
});

describe('configure screen', () => {
  const open = async () => {
    (useProduct as jest.Mock).mockReturnValue({ data: { ...baseProduct, modular } });
    const screen = await render(wrap(<ConfigureProduct />));
    const props = () => screen.getByTestId('product-configure-webview').props as WebViewProps;
    const send = (url: string, data: unknown) => act(() => props().onMessage?.({ nativeEvent: { url, data: JSON.stringify(data) } } as Parameters<NonNullable<WebViewProps['onMessage']>>[0]));
    return { screen, props, send };
  };
  const trusted = `${WEB_URL}/embed/configure/bagley-sofa`;
  it('builds the URL from validated inputs', async () => {
    const { props } = await open();
    expect((props().source as { uri: string }).uri).toBe(`${WEB_URL}/embed/configure/bagley-sofa?host=app&lng=en&from=${id}`);
    expect(props().originWhitelist).toEqual([new URL(WEB_URL).origin]);
    expect(configureUrl(WEB_URL, '../x', id, 'en')).toBeNull();
    expect(configureUrl(WEB_URL, 'bagley-sofa', 'bad', 'en')).toBeNull();
  });
  it('accepts ready/error only from the trusted origin and retries', async () => {
    const { screen, send } = await open();
    expect(screen.getByTestId('product-3d-loading')).toBeTruthy();
    await send('https://evil.test', { type: 'ready' });
    expect(screen.getByTestId('product-3d-loading')).toBeTruthy();
    await send(trusted, { type: 'ready' });
    expect(screen.queryByTestId('product-3d-loading')).toBeNull();
    await send(trusted, { type: 'error', message: 'x' });
    expect(screen.getByTestId('product-3d-error')).toBeTruthy();
  });
  it('routes only trusted placeCompose and product navs; ignores close and unknown', async () => {
    const { send } = await open();
    await send('https://evil.test', { type: 'nav', path: `/rooms?place=${id}&compose=${enc}` });
    expect(router.push).not.toHaveBeenCalled();
    await send(trusted, { type: 'nav', path: '/rooms' });
    await send(trusted, { type: 'nav', path: '/plans' });
    await send(trusted, { type: 'nav', path: '/v/someone' });
    await send(trusted, { type: 'close' });
    await send(trusted, { type: 'weird' });
    expect(router.push).not.toHaveBeenCalled();
    expect(router.back).not.toHaveBeenCalled();
    await send(trusted, { type: 'nav', path: `/rooms?place=${id}&compose=${enc}` });
    expect(router.push).toHaveBeenLastCalledWith({ pathname: '/product/[slug]/place', params: { slug: 'bagley', compose: draft } });
    // `place` is the chain's first module, not necessarily the loaded product: still routes through the loaded slug.
    await send(trusted, { type: 'nav', path: `/rooms?place=0192f0a1-7c3e-7000-8000-000000000001&compose=${enc}` });
    expect(router.push).toHaveBeenLastCalledWith({ pathname: '/product/[slug]/place', params: { slug: 'bagley', compose: draft } });
    await send(trusted, { type: 'nav', path: '/p/other-sofa' });
    expect(router.push).toHaveBeenLastCalledWith({ pathname: '/product/[slug]', params: { slug: 'other-sofa' } });
  });
});

describe('product screen', () => {
  it.each([['absent', undefined], ['null', null]])('hides Yapılandır when modular is %s', async (_name, value) => {
    (useProduct as jest.Mock).mockReturnValue({ data: value === undefined ? baseProduct : { ...baseProduct, modular: value } });
    const screen = await render(wrap(<ProductScreen />));
    expect(screen.getByTestId('place-in-saved-room')).toBeTruthy();
    expect(screen.queryByTestId('configure-product')).toBeNull();
  });
  it('shows Yapılandır when modular is set and opens the configure route', async () => {
    (useProduct as jest.Mock).mockReturnValue({ data: { ...baseProduct, modular } });
    const screen = await render(wrap(<ProductScreen />));
    const button = screen.getByTestId('configure-product');
    expect(button.props.accessibilityLabel).toBe('Configure Bagley');
    await fireEvent.press(button);
    expect(router.push).toHaveBeenCalledWith({ pathname: '/product/[slug]/configure', params: { slug: 'bagley' } });
  });
});

describe('room chooser without a module GLB', () => {
  const noGlb = { ...baseProduct, asset: null };
  it('shows the unavailable state without compose and the chooser with compose', async () => {
    (useProduct as jest.Mock).mockReturnValue({ data: noGlb });
    (useLocalSearchParams as jest.Mock).mockReturnValue({ slug: 'bagley' });
    const without = await render(wrap(<PlaceProduct />));
    expect(without.queryByTestId('place-room-picker')).toBeNull();
    without.unmount();
    (useLocalSearchParams as jest.Mock).mockReturnValue({ slug: 'bagley', compose: draft });
    const withDraft = await render(wrap(<PlaceProduct />));
    expect(withDraft.getByTestId('place-room-picker')).toBeTruthy();
  });
});
