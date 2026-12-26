import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { Dimensions, View } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import CaptureReview from '../app/rooms/capture-review';
import { useMe } from '../api/client';
import { discardCapture, removeObject, removeOpening, addOpening, reviewCapture, useCaptureStore } from '../capture/store';
import { sampleScanV2 } from '../capture/sample';
import type { CaptureMark, CaptureResultV2 } from '../capture/types';
import { FloorPlanCanvas } from '../rooms/FloorPlanCanvas';
import i18n from '../i18n';

jest.mock('expo-router', () => ({
  router: { replace: jest.fn(), push: jest.fn(), back: jest.fn() },
  Redirect: () => null,
  useLocalSearchParams: jest.fn(() => ({})),
}));
jest.mock('../api/client', () => ({ useMe: jest.fn(), client: { POST: jest.fn(), GET: jest.fn(), DELETE: jest.fn(), PATCH: jest.fn() } }));
jest.mock('../api/queryClient', () => ({ queryClient: { invalidateQueries: jest.fn().mockResolvedValue(undefined), clear: jest.fn() } }));
jest.mock('../rooms/FloorPlanCanvas', () => ({ FloorPlanCanvas: jest.fn(() => null) }));
jest.mock('react-native-gesture-handler', () => jest.requireActual('../test-utils/gestureMocks').gestureHandlerMock());
jest.mock('react-native-reanimated', () => jest.requireActual('../test-utils/gestureMocks').reanimatedMock());
jest.mock('react-native-worklets', () => jest.requireActual('../test-utils/gestureMocks').workletsMock());
jest.mock('../capabilities', () => ({ capabilityClass: 'A' }));

const detected = (x: number): CaptureMark => ({
  key: 'decor.plant', anchor: 'FLOOR', surface: 'floor', position: [x, 0, 2], method: 'detector', reseated: true, origin: 'detected', size: [0.5, 0.8], score: 0.9, n: 5,
});
/** The sample room (openings, a sofa and a table) with two detected plants: objects 2 and 3 are suggestions. */
function twoPlants(): CaptureResultV2 {
  return { ...sampleScanV2(), marks: [detected(1), detected(3)] };
}
const lastPlan = () => jest.mocked(FloorPlanCanvas).mock.calls.at(-1)![0];
const markNumbers = () => (lastPlan().marks ?? []).map((mark) => mark.n);
const wrap = () => render(
  <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, right: 0, bottom: 0, left: 0 } }}>
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })}><CaptureReview /></QueryClientProvider>
  </SafeAreaProvider>,
);
const measure = jest.fn();

beforeEach(async () => {
  jest.clearAllMocks();
  await i18n.changeLanguage('tr');
  jest.mocked(useMe).mockReturnValue({ data: { entitlements: {}, consents: [], consentRequirements: {}, features: [] } } as never);
  jest.spyOn(Dimensions, 'get').mockReturnValue({ width: 390, height: 844, scale: 3, fontScale: 1 });
  reviewCapture(twoPlants(), true, 'Room');
});
afterEach(async () => { await act(async () => { discardCapture(); }); jest.restoreAllMocks(); });

it('pins the plan above the scroll view in portrait and scrolls it with the content in landscape', async () => {
  const screen = await wrap();
  expect(screen.getByTestId('capture-review-plan-panel', { includeHiddenElements: true })).toBeTruthy();
  expect(lastPlan()).toMatchObject({ zoomable: true, onMultiTouch: undefined, wallNumbers: true, wallLabelPrefix: 'D' });
  await screen.unmount();
  jest.spyOn(Dimensions, 'get').mockReturnValue({ width: 844, height: 390, scale: 3, fontScale: 1 });
  const landscape = await wrap();
  expect(landscape.queryByTestId('capture-review-plan-panel', { includeHiddenElements: true })).toBeNull();
  const scroll = () => landscape.getByTestId('capture-review-scroll');
  expect(scroll().props.scrollEnabled).toBe(true);
  await act(async () => { lastPlan().onMultiTouch!(true); });
  expect(scroll().props.scrollEnabled).toBe(false);
});

it('numbers openings and objects once, reads them on the rows and keeps them when an item is removed or added', async () => {
  const screen = await wrap();
  const k = useCaptureStore.getState().input!.openings.length;
  const total = k + useCaptureStore.getState().input!.capturedObjects.length;
  expect([...markNumbers()].sort((a, b) => a - b)).toEqual(Array.from({ length: total }, (_, i) => i + 1));
  expect(screen.getByTestId('capture-opening-0').props.accessibilityLabel).toMatch(/^1, /);
  // Suggestions come before the other objects, as on screen.
  expect(screen.getByTestId('capture-suggestion-text-2').props.accessibilityLabel).toMatch(new RegExp(`^${k + 1}, `));
  expect(screen.getByTestId('capture-suggestion-text-3').props.accessibilityLabel).toMatch(new RegExp(`^${k + 2}, `));
  expect(screen.getByTestId('capture-object-0').props.accessibilityLabel).toMatch(new RegExp(`^${k + 3}, `));
  await act(async () => { removeObject(2); });
  expect(markNumbers()).not.toContain(k + 1);
  expect(screen.getByTestId('capture-suggestion-text-2').props.accessibilityLabel).toMatch(new RegExp(`^${k + 2}, `));
  const opening = useCaptureStore.getState().input!.openings[0]!;
  await act(async () => { removeOpening(0); });
  await act(async () => { addOpening(opening); });
  // The added opening takes the next free number; nothing else moved.
  expect(useCaptureStore.getState().planNumbers.openings).toEqual([...Array.from({ length: k - 1 }, (_, i) => i + 2), total + 1]);
});

it('a tap on a mark highlights the item and scrolls to its row; a row tap highlights it on the plan', async () => {
  jest.spyOn(View.prototype, 'measureLayout' as never).mockImplementation(((_to: unknown, done: (x: number, y: number) => void) => { measure(); done(0, 500); }) as never);
  const screen = await wrap();
  const k = useCaptureStore.getState().input!.openings.length;
  const selected = () => lastPlan().marks!.filter((mark) => mark.selected).map((mark) => mark.n);
  await act(async () => { lastPlan().onMarkPress!(k + 2); });
  expect(lastPlan().highlightObjectId).toBe('object-3');
  expect(selected()).toEqual([k + 2]);
  expect(screen.getByTestId('capture-suggestion-text-3').props.accessibilityState.selected).toBe(true);
  await waitFor(() => expect(measure).toHaveBeenCalled());
  await act(async () => { lastPlan().onMarkPress!(1); });
  expect(lastPlan().highlightOpeningId).toBe('opening-0');
  expect(lastPlan().highlightObjectId).toBeUndefined();
  await fireEvent.press(screen.getByTestId('capture-suggestion-text-2'));
  expect(lastPlan().highlightObjectId).toBe('object-2');
  expect(selected()).toEqual([k + 1]);
});

it('shows no item numbers while a surface row has its own dots on the plan', async () => {
  await wrap();
  const item = { id: '00000000-0000-4000-8000-000000000001', score: 0.8, observations: 3, size: [0.3, 0.3] as [number, number], at: [1, 1] as [number, number] };
  await act(async () => {
    const meta = useCaptureStore.getState().meta!;
    useCaptureStore.setState({ meta: { ...meta, surfaceSuggestions: [{ cls: 'hob', key: 'appliances.hob', count: 1, approx: false, score: 0.8, items: [item] }] }, surfaceFocus: 'hob', surfaceShown: [] });
  });
  expect(lastPlan().surfaceMarkers).toHaveLength(1);
  expect(lastPlan().marks).toEqual([]);
});

it('gives the plan tap back to the walls while one is being picked for a new opening', async () => {
  const screen = await wrap();
  await fireEvent.press(screen.getByTestId('capture-opening-add'));
  expect(lastPlan().marks).toEqual([]);
  expect(lastPlan().onMarkPress).toBeUndefined();
  expect(lastPlan().onWall).toBeDefined();
});
