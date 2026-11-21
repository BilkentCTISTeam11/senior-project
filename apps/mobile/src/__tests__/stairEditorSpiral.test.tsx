import { cleanup, fireEvent, render } from '@testing-library/react-native';
import { QueryClientProvider } from '@tanstack/react-query';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { ReactNode } from 'react';
import { queryClient } from '../api/queryClient';
import { StairEditor } from '../capture/StairEditor';
import type { HomeDetail } from '../capture/homeCapture.api';
import i18n from '../i18n';

jest.mock('react-native-gesture-handler', () => jest.requireActual('../test-utils/gestureMocks').gestureHandlerMock());
jest.mock('react-native-reanimated', () => jest.requireActual('../test-utils/gestureMocks').reanimatedMock());
jest.mock('react-native-worklets', () => jest.requireActual('../test-utils/gestureMocks').workletsMock());
jest.mock('../capabilities', () => ({ capabilityClass: 'A' }));
jest.mock('../api/client', () => ({ client: { GET: jest.fn(), PATCH: jest.fn(), POST: jest.fn(), DELETE: jest.fn() }, useMe: jest.fn() }));
jest.mock('../ui/Toast', () => ({ ...jest.requireActual('../ui/Toast'), toast: { show: jest.fn() } }));
jest.mock('../rooms/pinnedPlan', () => ({ usePinnedPlan: () => ({ pinned: false, showPanel: false, maxWidth: 400 }) }));
const mockAdd = jest.fn();
jest.mock('../capture/homeCapture.api', () => ({ ...jest.requireActual('../capture/homeCapture.api'), addStair: (...a: unknown[]) => mockAdd(...a), updateStair: (...a: unknown[]) => mockAdd(...a) }));

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={queryClient}><SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, bottom: 0, left: 0, right: 0 } }}>{children}</SafeAreaProvider></QueryClientProvider>;
}
const square = [[0, 0], [6, 0], [6, 6], [0, 6]];
const space = (id: string, levelId: string) => ({
  id, levelId, kind: 'ROOM', roomType: null, elevation: 0, rotationY: 0, x: 0, z: 0, placed: true,
  room: { id: `r-${id}`, name: id, invalid: false, ceilingHeight: 2.6, floorPolygon: square, openings: [], structures: [], structureOpenings: [], hasCapturedStairs: true },
});
const uParams = { version: 1, type: 'U', origin: [1, 1], direction: 0, width: 0.9, riserCount: 16, treadDepth: 0.27, turn: 'LEFT', flightSplit: 8, landingDepth: 0.9, flightGap: 0.3 };
const home = {
  id: 'h1', name: 'Flat', customName: null, createdAt: '2026-11-08T10:00:00Z', updatedAt: '2026-11-08T10:00:00Z',
  levels: [{ id: 'l1', name: 'Ground', elevation: 0, sortOrder: 0 }, { id: 'l2', name: 'Upstairs', elevation: 2.8, sortOrder: 1 }],
  spaces: [space('s-a', 'l1'), space('s-b', 'l2')],
  connections: [{ id: 'cs1', kind: 'STAIR', openingAId: null, openingBId: null, params: uParams, source: 'USER', spaceAId: 's-a', spaceBId: 's-b', stale: false }],
} as unknown as HomeDetail;
const open = () => render(<StairEditor home={home} connectionId="cs1" onClose={jest.fn()} />, { wrapper });
type Screen = Awaited<ReturnType<typeof open>>;
const press = (s: Screen, id: string) => fireEvent.press(s.getByTestId(id));
const val = (s: Screen, id: string) => s.getByTestId(`stair-${id}-value`).props.accessibilityValue.text as string;

beforeEach(async () => { await AsyncStorage.clear(); queryClient.clear(); jest.clearAllMocks(); mockAdd.mockResolvedValue({}); await i18n.changeLanguage('tr'); });
afterEach(async () => { await cleanup(); queryClient.clear(); });

describe('P3-6f f4 spiral editor (phone)', () => {
  it('Spiral and Helezon cards show the Spiral section and hide the linear-only controls', async () => {
    const s = await open();
    expect(s.queryByTestId('stair-section-spiral')).toBeNull();
    expect(s.getByTestId('stair-stepper-width')).toBeTruthy();
    await press(s, 'stair-type-SPIRAL');
    expect(s.getByTestId('stair-type-SPIRAL').props.accessibilityState.checked).toBe(true);
    expect(s.getByTestId('stair-section-spiral')).toBeTruthy();
    for (const id of ['width', 'treadDepth', 'flightSplit', 'landingDepth']) expect(s.queryByTestId(`stair-stepper-${id}`)).toBeNull();
    expect(s.queryByTestId('stair-turn')).toBeNull();
    expect(s.queryByTestId('stair-steps')).toBeNull();
    expect(s.queryByTestId('stair-section-merdiven')).toBeNull();
    expect(s.queryByTestId('stair-section-goz')).toBeNull();
    expect(s.queryByTestId('stair-rail-inner')).toBeNull();
    expect(s.getByTestId('stair-radial-derived')).toBeTruthy();
    expect(s.getByTestId('stair-rotate')).toHaveTextContent(i18n.t('homes.stairs.editor.placement.rotate15'));
    expect(s.getByTestId('stair-flip')).toBeTruthy();
    await press(s, 'stair-type-HELICAL');
    expect(s.getByTestId('stair-section-spiral')).toBeTruthy();
    expect(val(s, 'innerDiameter')).toBe(i18n.t('homes.stairs.editor.cm', { value: 60 }));
    await press(s, 'stair-innerDiameter-inc');
    expect(val(s, 'innerDiameter')).toBe(i18n.t('homes.stairs.editor.cm', { value: 65 }));
    expect(s.getByTestId('stair-rail-inner')).toBeTruthy();
  });

  it('steppers dispatch setRadial with clamps; rotate and flip; save carries v3 radial params; back to U works', async () => {
    const s = await open();
    await press(s, 'stair-type-SPIRAL');
    const cm = (v: number) => i18n.t('homes.stairs.editor.cm', { value: v });
    const deg = (v: number) => i18n.t('homes.stairs.editor.degrees', { value: v });
    expect(val(s, 'outerDiameter')).toBe(cm(160));
    await press(s, 'stair-outerDiameter-inc');
    expect(val(s, 'outerDiameter')).toBe(cm(165));
    await press(s, 'stair-outerDiameter-dec'); await press(s, 'stair-outerDiameter-dec');
    expect(val(s, 'outerDiameter')).toBe(cm(155));
    expect(val(s, 'innerDiameter')).toBe(cm(12));
    await press(s, 'stair-innerDiameter-inc');
    expect(val(s, 'innerDiameter')).toBe(cm(13));
    await press(s, 'stair-totalAngle-dec');
    expect(val(s, 'totalAngle')).toBe(deg(270));
    await press(s, 'stair-totalAngleFine-inc');
    expect(val(s, 'totalAngle')).toBe(deg(285));
    for (let i = 0; i < 6; i++) await press(s, 'stair-totalAngle-inc');
    expect(val(s, 'totalAngle')).toBe(deg(450));
    expect(s.getByTestId('stair-totalAngle-inc').props.accessibilityState.disabled).toBe(true);
    const a0 = parseFloat(val(s, 'startAngle'));
    await press(s, 'stair-startAngle-inc');
    expect(parseFloat(val(s, 'startAngle'))).toBeCloseTo(a0 + 15, 0);
    await press(s, 'stair-rotate');
    expect(parseFloat(val(s, 'startAngle'))).toBeCloseTo(a0 + 30, 0);
    expect(s.getByTestId('stair-rotation-CCW').props.accessibilityState.checked).toBe(true);
    await press(s, 'stair-flip');
    expect(s.getByTestId('stair-rotation-CW').props.accessibilityState.checked).toBe(true);
    await press(s, 'stair-rotation-CCW');
    expect(s.getByTestId('stair-rotation-CCW').props.accessibilityState.checked).toBe(true);
    await press(s, 'stair-save');
    expect(mockAdd.mock.calls.at(-1)![2].params).toMatchObject({ version: 3, type: 'SPIRAL', radial: { outerRadius: 0.775, innerRadius: 0.065, totalAngle: 450, rotation: 'CCW' } });
    await press(s, 'stair-type-U');
    expect(s.queryByTestId('stair-section-spiral')).toBeNull();
    expect(s.getByTestId('stair-stepper-width')).toBeTruthy();
  });

  it('help sentences, spiral preset applies and Geri al restores', async () => {
    const s = await open();
    await press(s, 'stair-type-SPIRAL');
    await press(s, 'stair-help-outerDiameter');
    expect(s.getByTestId('stair-help-text-outerDiameter').props.children).toBe('Merdivenin kapladığı dairenin çapı.');
    await press(s, 'stair-help-innerDiameter');
    expect(s.getByTestId('stair-help-text-innerDiameter').props.children).toBe('Ortadaki taşıyıcı direğin kalınlığı.');
    await press(s, 'stair-help-totalAngle');
    expect(s.getByTestId('stair-help-text-totalAngle').props.children).toBe('Merdivenin alttan üste kaç derece döndüğü; tam tur 360°.');
    await press(s, 'stair-help-startAngle');
    expect(s.getByTestId('stair-help-text-startAngle').props.children).toBe('İlk basamağın hangi yöne baktığı.');
    await press(s, 'stair-type-U');
    await press(s, 'stair-preset-spiral-pole');
    expect(s.getByTestId('stair-type-SPIRAL').props.accessibilityState.checked).toBe(true);
    await press(s, 'stair-undo');
    expect(s.getByTestId('stair-type-U').props.accessibilityState.checked).toBe(true);
  });

  it('the escape headroom label exists in tr and en for the Yönetmelik list', () => {
    for (const lng of ['tr', 'en']) expect(i18n.t('homes.stairs.editor.v2.yonetmelik.items.ESCAPE_HEADROOM', { lng })).not.toBe('homes.stairs.editor.v2.yonetmelik.items.ESCAPE_HEADROOM');
  });
});

describe('curved stair railing options', () => {
  it('hides wall handrail and turn newels for radial types, keeps edge height; switching from U resets them', async () => {
    const s = await open();
    await press(s, 'stair-preset-u-landing-balusters'); // START_TURNS newel
    await press(s, 'stair-type-SPIRAL');
    expect(s.queryByTestId('stair-wall-handrail')).toBeNull();
    expect(s.queryByTestId('stair-newel-at-TURNS')).toBeNull();
    expect(s.queryByTestId('stair-newel-at-START_TURNS')).toBeNull();
    expect(s.getByTestId('stair-newel-at-START').props.accessibilityState.checked).toBe(true);
    expect(s.getByTestId('stair-stepper-edge-height')).toBeTruthy();
  });
});
