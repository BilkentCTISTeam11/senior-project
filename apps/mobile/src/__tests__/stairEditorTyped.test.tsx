import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react-native';
import { QueryClientProvider } from '@tanstack/react-query';
import { AccessibilityInfo, Keyboard, StyleSheet } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { ReactNode } from 'react';
import { client } from '../api/client';
import { queryClient } from '../api/queryClient';
import { StairEditor } from '../capture/StairEditor';
import type { HomeDetail } from '../capture/homeCapture.api';
import { animationLog, resetAnimationLog, setReducedMotion } from '../test-utils/gestureMocks';
import i18n from '../i18n';

jest.mock('react-native-gesture-handler', () => jest.requireActual('../test-utils/gestureMocks').gestureHandlerMock());
jest.mock('react-native-reanimated', () => jest.requireActual('../test-utils/gestureMocks').reanimatedMock());
jest.mock('react-native-worklets', () => jest.requireActual('../test-utils/gestureMocks').workletsMock());
jest.mock('../capabilities', () => ({ capabilityClass: 'A' }));
jest.mock('../api/client', () => ({ client: { GET: jest.fn(), PATCH: jest.fn(), POST: jest.fn(), DELETE: jest.fn() }, useMe: jest.fn() }));
jest.mock('../ui/Toast', () => ({ ...jest.requireActual('../ui/Toast'), toast: { show: jest.fn() } }));

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={queryClient}><SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, bottom: 0, left: 0, right: 0 } }}>{children}</SafeAreaProvider></QueryClientProvider>;
}
const square = [[0, 0], [6, 0], [6, 6], [0, 6]];
const space = (id: string, levelId: string) => ({
  id, levelId, kind: 'ROOM', roomType: null, elevation: 0, rotationY: 0, x: 0, z: 0, placed: true,
  room: { id: `r-${id}`, name: id, invalid: false, ceilingHeight: 2.6, floorPolygon: square, openings: [], structures: [], structureOpenings: [], hasCapturedStairs: true },
});
const straight = { version: 1, type: 'STRAIGHT', origin: [1, 1], direction: 0, width: 0.9, riserCount: 16, treadDepth: 0.27 };
const uParams = { version: 1, type: 'U', origin: [1, 1], direction: 0, width: 0.9, riserCount: 16, treadDepth: 0.27, turn: 'LEFT', flightSplit: 8, landingDepth: 0.9, flightGap: 0.3 };
const homeWith = (params: unknown) => ({
  id: 'h1', name: 'Flat', customName: null, createdAt: '2026-11-08T10:00:00Z', updatedAt: '2026-11-08T10:00:00Z',
  levels: [{ id: 'l1', name: 'Ground', elevation: 0, sortOrder: 0 }, { id: 'l2', name: 'Upstairs', elevation: 2.8, sortOrder: 1 }],
  spaces: [space('s-a', 'l1'), space('s-b', 'l2')],
  connections: [{ id: 'cs1', kind: 'STAIR', openingAId: null, openingBId: null, params, source: 'USER', spaceAId: 's-a', spaceBId: 's-b', stale: false }],
}) as unknown as HomeDetail;
const editor = (params: unknown) => <StairEditor home={homeWith(params)} connectionId="cs1" onClose={jest.fn()} />;
const open = (params: unknown) => render(editor(params), { wrapper });
type Screen = Awaited<ReturnType<typeof open>>;
const press = async (screen: Screen, id: string) => { await fireEvent.press(screen.getByTestId(id)); };
const valueText = (screen: Screen, id: string) => screen.getByTestId(`stair-${id}-value`).props.accessibilityValue.text as string;
/** Taps the value, types, and submits (the keypad has no Done on iOS: blur applies too, see below). */
const type = async (screen: Screen, id: string, text: string, how: 'submitEditing' | 'blur' = 'submitEditing') => {
  await press(screen, `stair-${id}-value-press`);
  const input = screen.getByTestId(`stair-${id}-input`);
  await fireEvent.changeText(input, text);
  await fireEvent(input, how);
};
const saved = () => (jest.mocked(client.PATCH).mock.calls.at(-1) as unknown as [string, { body: { params: Record<string, unknown> } }])[1].body.params;

beforeEach(async () => {
  await AsyncStorage.clear(); queryClient.clear(); jest.clearAllMocks(); resetAnimationLog(); setReducedMotion(false);
  jest.mocked(AccessibilityInfo.isScreenReaderEnabled).mockImplementation(() => Promise.resolve(false));
  await i18n.changeLanguage('tr');
  (client.PATCH as jest.Mock).mockResolvedValue({ data: {}, response: { ok: true, status: 200 } });
});
afterEach(async () => { await cleanup(); queryClient.clear(); setReducedMotion(false); });

describe('typed stepper values (P3-6j)', () => {
  it('a tap on the value opens a decimal-pad field prefilled in the unit shown; the label is the stepper name', async () => {
    const screen = await open(straight);
    expect(screen.queryByTestId('stair-width-input')).toBeNull();
    await press(screen, 'stair-width-value-press');
    const input = screen.getByTestId('stair-width-input');
    expect(input.props.keyboardType).toBe('decimal-pad');
    expect(input.props.value).toBe('90');
    expect(input.props.accessibilityLabel).toBe(i18n.t('homes.stairs.editor.width'));
    expect(screen.getByTestId('stair-width-dec')).toBeTruthy();
    expect(screen.getByTestId('stair-width-inc')).toBeTruthy();
  });

  it('the Turkish comma and the dot both work; the value rounds to the step', async () => {
    const screen = await open(straight);
    await type(screen, 'width', '97,4');
    expect(screen.queryByTestId('stair-width-input')).toBeNull();
    expect(valueText(screen, 'width')).toBe('95 cm');
    await type(screen, 'width', '112.6');
    expect(valueText(screen, 'width')).toBe('115 cm');
    expect(screen.queryByTestId('stair-width-limit')).toBeNull();
  });

  it('clamps to the same limits as the buttons and says which one applied', async () => {
    const screen = await open(straight);
    await type(screen, 'width', '20');
    expect(valueText(screen, 'width')).toBe('50 cm');
    expect(screen.getByTestId('stair-width-limit').props.children).toBe('En az 50 cm');
    expect(screen.getByTestId('stair-width-dec').props.accessibilityState.disabled).toBe(true);
    await type(screen, 'width', '999');
    expect(valueText(screen, 'width')).toBe('300 cm');
    expect(screen.getByTestId('stair-width-limit').props.children).toBe('En çok 300 cm');
    await press(screen, 'stair-width-dec');
    expect(screen.queryByTestId('stair-width-limit')).toBeNull();
  });

  it('a count limit has no unit; the count stepper takes whole numbers', async () => {
    const screen = await open(straight);
    await type(screen, 'riserCount', '1');
    expect(valueText(screen, 'riserCount')).toBe('2');
    expect(screen.getByTestId('stair-riserCount-limit').props.children).toBe('En az 2');
    await type(screen, 'riserCount', '18,4');
    expect(valueText(screen, 'riserCount')).toBe('18');
  });

  it('an empty entry restores the previous value with no line; text that is not a number restores it and says so', async () => {
    const screen = await open(straight);
    await type(screen, 'width', '');
    expect(valueText(screen, 'width')).toBe('90 cm');
    expect(screen.queryByTestId('stair-width-invalid')).toBeNull();
    await type(screen, 'width', 'abc');
    expect(valueText(screen, 'width')).toBe('90 cm');
    expect(screen.queryByTestId('stair-width-limit')).toBeNull();
    expect(screen.getByTestId('stair-width-invalid').props.children).toBe('Geçersiz değer');
    expect(screen.getByTestId('stair-width-invalid').props.accessibilityLiveRegion).toBe('polite');
    expect(screen.getByTestId('stair-save').props.accessibilityState.disabled).toBe(true); // nothing changed
  });

  it.each(['abc', '1.2.3', '-', '1,2,3', '--5'])('the entry "%s" is invalid: reverts, shows "Geçersiz değer" and is announced', async (text) => {
    const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibilityWithOptions').mockImplementation(() => {});
    const screen = await open(straight);
    await type(screen, 'width', text);
    expect(valueText(screen, 'width')).toBe('90 cm');
    expect(screen.getByTestId('stair-width-invalid').props.children).toBe('Geçersiz değer');
    expect(announce).toHaveBeenCalledWith('Geçersiz değer', { queue: true });
    await type(screen, 'width', '100'); // a good entry afterwards clears the line
    expect(screen.queryByTestId('stair-width-invalid')).toBeNull();
    expect(valueText(screen, 'width')).toBe('100 cm');
  });

  it('the limit line (and the invalid line) clears when the value changes by any other means: a button, a preset, undo', async () => {
    const screen = await open(straight);
    await type(screen, 'width', '20');
    expect(screen.getByTestId('stair-width-limit').props.children).toBe('En az 50 cm');
    await press(screen, 'stair-width-inc');
    expect(screen.queryByTestId('stair-width-limit')).toBeNull();
    await type(screen, 'riserCount', '1');
    expect(valueText(screen, 'riserCount')).toBe('2');
    expect(screen.getByTestId('stair-riserCount-limit')).toBeTruthy();
    // a preset re-derives the riser count: the line goes; it stays gone after undo
    const [preset] = screen.getAllByTestId(/^stair-preset-/);
    await press(screen, preset!.props.testID as string);
    expect(valueText(screen, 'riserCount')).not.toBe('2');
    expect(screen.queryByTestId('stair-riserCount-limit')).toBeNull();
    await press(screen, 'stair-undo');
    expect(valueText(screen, 'riserCount')).toBe('2');
    expect(screen.queryByTestId('stair-riserCount-limit')).toBeNull();
    // a limit entry that leaves the value where it is keeps its line
    await type(screen, 'riserCount', '1');
    expect(screen.getByTestId('stair-riserCount-limit').props.children).toBe('En az 2');
  });

  it('blur applies the entry once; a − / + press cancels an open field', async () => {
    const screen = await open(straight);
    await type(screen, 'width', '100', 'blur');
    expect(valueText(screen, 'width')).toBe('100 cm');
    await press(screen, 'stair-width-value-press');
    await fireEvent.changeText(screen.getByTestId('stair-width-input'), '200');
    await press(screen, 'stair-width-inc');
    expect(screen.queryByTestId('stair-width-input')).toBeNull();
    expect(valueText(screen, 'width')).toBe('105 cm');
  });

  it('Save, Cancel and Delete blur a focused field on press-in, so the typed value is applied before onPress', async () => {
    const dismiss = jest.spyOn(Keyboard, 'dismiss').mockImplementation(() => {});
    const screen = await open(straight);
    await press(screen, 'stair-width-inc'); // a dirty draft: Save is enabled
    for (const id of ['stair-save', 'stair-cancel', 'stair-delete']) {
      dismiss.mockClear();
      await fireEvent(screen.getByTestId(id), 'pressIn');
      expect(dismiss).toHaveBeenCalledTimes(1);
    }
  });

  it('a value typed and then Save pressed (no Done key on the decimal pad): the press-in blur applies it and the save carries it', async () => {
    const screen = await open(straight);
    await press(screen, 'stair-riserCount-inc'); // make the draft dirty so Save is enabled
    await press(screen, 'stair-width-value-press');
    const input = screen.getByTestId('stair-width-input');
    await fireEvent.changeText(input, '95');
    // On a device Keyboard.dismiss() blurs the focused field; the test stands in for it.
    jest.spyOn(Keyboard, 'dismiss').mockImplementation(() => { fireEvent(input, 'blur'); });
    await fireEvent(screen.getByTestId('stair-save'), 'pressIn');
    await press(screen, 'stair-save');
    await waitFor(() => expect(client.PATCH).toHaveBeenCalledTimes(1));
    expect(saved().width).toBe(0.95);
    expect(saved().riserCount).toBe(17);
  });

  it('Back (top bar) blurs a focused field on touch-start: a typed value makes the draft changed, so closing asks before discarding', async () => {
    const onClose = jest.fn();
    const screen = await render(<StairEditor home={homeWith(straight)} connectionId="cs1" onClose={onClose} />, { wrapper });
    await press(screen, 'stair-width-value-press');
    const input = screen.getByTestId('stair-width-input');
    await fireEvent.changeText(input, '95');
    jest.spyOn(Keyboard, 'dismiss').mockImplementation(() => { fireEvent(input, 'blur'); });
    const back = screen.getByLabelText(i18n.t('common.back'));
    await fireEvent(back, 'touchStart');
    await fireEvent.press(back);
    expect(screen.getByTestId('stair-discard-dialog')).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('the decimal pad has a Done bar on iOS (one accessory, shared by id), whose button dismisses the keyboard', async () => {
    const dismiss = jest.spyOn(Keyboard, 'dismiss').mockImplementation(() => {});
    const screen = await open(straight);
    await press(screen, 'stair-width-value-press');
    const id = screen.getByTestId('stair-width-input').props.inputAccessoryViewID as string;
    expect(id).toBeTruthy();
    const done = screen.getByTestId('stair-keyboard-done');
    expect(screen.getByText(i18n.t('capture.home.review.done'))).toBeTruthy();
    await fireEvent.press(done);
    expect(dismiss).toHaveBeenCalled();
  });

  it('goes through the same handler as the buttons: the saved draft is the same', async () => {
    const byButton = await open(straight);
    await press(byButton, 'stair-width-inc');
    await press(byButton, 'stair-save');
    await waitFor(() => expect(client.PATCH).toHaveBeenCalledTimes(1));
    const viaButton = saved();
    await cleanup();
    const typed = await open(straight);
    await type(typed, 'width', '95');
    await press(typed, 'stair-save');
    await waitFor(() => expect(client.PATCH).toHaveBeenCalledTimes(2));
    expect(saved()).toEqual(viaButton);
    expect(saved().width).toBe(0.95);
  });

  it('works for the per-step steppers (rise 0.5 cm step) and for a section stepper (flight gap)', async () => {
    const screen = await open(straight);
    await press(screen, 'stair-steps-toggle');
    await type(screen, 'step-0-rise', '17,3');
    expect(valueText(screen, 'step-0-rise')).toBe('17.5 cm');
    await cleanup();
    const u = await open(uParams);
    await type(u, 'flightGap', '12');
    expect(valueText(u, 'flightGap')).toBe('10 cm');
    await type(u, 'flightGap', '80');
    expect(valueText(u, 'flightGap')).toBe('50 cm');
    expect(u.getByTestId('stair-flightGap-limit').props.children).toBe('En çok 50 cm');
  });

  it('the typed value is at least 44 pt tall (a touch target)', async () => {
    const screen = await open(straight);
    expect(StyleSheet.flatten(screen.getByTestId('stair-width-value-press').props.style).minHeight).toBeGreaterThanOrEqual(44);
  });
});

describe('top bar hides on scroll (P3-6j)', () => {
  // The bar's `settling` window runs on Date.now(): every scroll below is 400 ms after the previous one (past the slide + 100 ms).
  let clock = 1_000_000;
  beforeEach(() => { clock = 1_000_000; jest.spyOn(Date, 'now').mockImplementation(() => clock); });
  const scrollTo = async (screen: Screen, y: number, sizes: { content: number; layout: number } = { content: 4000, layout: 700 }) => {
    clock += 400;
    await fireEvent.scroll(screen.getByTestId('stair-editor-scroll'), { nativeEvent: { contentOffset: { y }, contentSize: { height: sizes.content }, layoutMeasurement: { height: sizes.layout } } });
    await screen.rerender(editor(straight)); // the mock's animated styles are read at render
  };
  const rowHeight = (screen: Screen) => StyleSheet.flatten(screen.getByTestId('stair-top-bar-row').props.style).height as number;

  it('scrolling down by more than 8 px hides it, a scroll up of more than 4 px shows it, the top shows it', async () => {
    const screen = await open(straight);
    expect(rowHeight(screen)).toBe(56);
    await scrollTo(screen, 6);
    expect(rowHeight(screen)).toBe(56);
    await scrollTo(screen, 120);
    expect(rowHeight(screen)).toBe(0);
    await scrollTo(screen, 117);
    expect(rowHeight(screen)).toBe(0);
    await scrollTo(screen, 114);
    expect(rowHeight(screen)).toBe(56);
    await scrollTo(screen, 300);
    expect(rowHeight(screen)).toBe(0);
    await scrollTo(screen, 0);
    expect(rowHeight(screen)).toBe(56);
  });

  it('ignores the rubber band past the end of the range, and a bounce right after a hide does not bring the bar back', async () => {
    const screen = await open(straight);
    const range = { content: 1000, layout: 700 }; // scroll range 300
    await scrollTo(screen, 200, range);
    expect(rowHeight(screen)).toBe(0);
    clock += 100; // inside the settling window: the view grew and clamps its offset
    await fireEvent.scroll(screen.getByTestId('stair-editor-scroll'), { nativeEvent: { contentOffset: { y: 150 }, contentSize: { height: 1000 }, layoutMeasurement: { height: 756 } } });
    await screen.rerender(editor(straight));
    expect(rowHeight(screen)).toBe(0);
    await scrollTo(screen, 330, range); // pulled past the end: counts as the end of the range, not as a scroll
    expect(rowHeight(screen)).toBe(0);
    await scrollTo(screen, 300, range); // the bounce back to the end is not a scroll up
    expect(rowHeight(screen)).toBe(0);
    await scrollTo(screen, 290, range);
    expect(rowHeight(screen)).toBe(56);
  });

  it('never hides when the scroll range is under two bar rows', async () => {
    const screen = await open(straight);
    await scrollTo(screen, 90, { content: 780, layout: 700 }); // range 80
    expect(rowHeight(screen)).toBe(56);
    await scrollTo(screen, 40, { content: 810, layout: 700 }); // range 110, still under 112
    await scrollTo(screen, 108, { content: 810, layout: 700 });
    expect(rowHeight(screen)).toBe(56);
    await scrollTo(screen, 150, { content: 850, layout: 700 }); // range 150: hides
    expect(rowHeight(screen)).toBe(0);
  });

  it('animates with a timing unless reduced motion is on', async () => {
    const screen = await open(straight);
    await scrollTo(screen, 120);
    expect(animationLog).toEqual([{ kind: 'timing', target: 0 }]);
    await scrollTo(screen, 100);
    expect(animationLog.at(-1)).toEqual({ kind: 'timing', target: 1 });
    await cleanup();
    resetAnimationLog(); setReducedMotion(true);
    const reduced = await open(straight);
    await scrollTo(reduced, 120);
    expect(rowHeight(reduced)).toBe(0);
    await scrollTo(reduced, 100);
    expect(rowHeight(reduced)).toBe(56);
    expect(animationLog).toEqual([]);
  });

  it('stays shown while a screen reader is on', async () => {
    jest.mocked(AccessibilityInfo.isScreenReaderEnabled).mockImplementation(() => Promise.resolve(true));
    const screen = await open(straight);
    await act(async () => { await Promise.resolve(); });
    await scrollTo(screen, 200);
    expect(rowHeight(screen)).toBe(56);
  });

  it('stays shown while a dialog is open and follows the scroll again after it closes', async () => {
    const screen = await open(straight);
    await press(screen, 'stair-delete');
    await scrollTo(screen, 200);
    expect(rowHeight(screen)).toBe(56);
    await fireEvent.press(screen.getAllByText(i18n.t('common.cancel')).at(-1)!);
    await scrollTo(screen, 0);
    await scrollTo(screen, 200);
    expect(rowHeight(screen)).toBe(0);
  });

  describe('the view toggles hide with the bar (P3-6k)', () => {
    /** The collapsing wrapper of a toggle row and the inner view that reports its natural height. */
    const rowOf = (screen: Screen, id: string) => { const inner = screen.getByTestId(id).parent!; return { inner, outer: inner.parent! }; };
    const measure = async (screen: Screen, id: string, height: number) => { await fireEvent(rowOf(screen, id).inner, 'layout', { nativeEvent: { layout: { x: 0, y: 0, width: 300, height } } }); };
    const heightOf = (screen: Screen, id: string) => StyleSheet.flatten(rowOf(screen, id).outer.props.style).height as number | undefined;
    const slideOf = (screen: Screen, id: string) => (StyleSheet.flatten(rowOf(screen, id).inner.props.style).transform as { translateY: number }[])[0]!.translateY;

    it('the Plan / 3D row and the lower / upper row collapse to 0 on a scroll down and return on a scroll up, with the bar', async () => {
      const screen = await open(straight);
      expect(heightOf(screen, 'stair-plan-view')).toBeUndefined(); // natural height until measured
      await measure(screen, 'stair-preview-switch', 60);
      await measure(screen, 'stair-plan-view', 60);
      await scrollTo(screen, 0);
      for (const id of ['stair-preview-switch', 'stair-plan-view']) expect(heightOf(screen, id)).toBe(60); // the inner view's own height (row + the 8 pt gap folded in)
      await scrollTo(screen, 6);
      expect(heightOf(screen, 'stair-plan-view')).toBe(60);
      await scrollTo(screen, 120);
      expect(rowHeight(screen)).toBe(0);
      for (const id of ['stair-preview-switch', 'stair-plan-view']) { expect(heightOf(screen, id)).toBe(0); expect(slideOf(screen, id)).toBe(-60); }
      await scrollTo(screen, 117);
      expect(heightOf(screen, 'stair-plan-view')).toBe(0);
      await scrollTo(screen, 114);
      expect(rowHeight(screen)).toBe(56);
      for (const id of ['stair-preview-switch', 'stair-plan-view']) { expect(heightOf(screen, id)).toBe(60); expect(slideOf(screen, id)).toBeCloseTo(0); }
      await scrollTo(screen, 300);
      expect(heightOf(screen, 'stair-plan-view')).toBe(0);
      await scrollTo(screen, 0);
      expect(heightOf(screen, 'stair-preview-switch')).toBe(60);
    });

    it('the plan and the buttons stay mounted while hidden, and share the bar\'s timing (none with reduced motion)', async () => {
      const screen = await open(straight);
      await measure(screen, 'stair-plan-view', 60);
      await scrollTo(screen, 120);
      expect(screen.getByTestId('stair-plan')).toBeTruthy();
      expect(screen.getByTestId('stair-plan-view-lower')).toBeTruthy();
      expect(animationLog).toEqual([{ kind: 'timing', target: 0 }]); // one animation drives the bar and the rows
      await cleanup();
      resetAnimationLog(); setReducedMotion(true);
      const reduced = await open(straight);
      await measure(reduced, 'stair-plan-view', 60);
      await scrollTo(reduced, 120);
      expect(heightOf(reduced, 'stair-plan-view')).toBe(0);
      await scrollTo(reduced, 100);
      expect(heightOf(reduced, 'stair-plan-view')).toBe(60);
      expect(animationLog).toEqual([]);
    });

    it('stays shown for a screen reader and while a dialog is open', async () => {
      jest.mocked(AccessibilityInfo.isScreenReaderEnabled).mockImplementation(() => Promise.resolve(true));
      const reader = await open(straight);
      await act(async () => { await Promise.resolve(); });
      await measure(reader, 'stair-plan-view', 60);
      await scrollTo(reader, 200);
      expect(heightOf(reader, 'stair-plan-view')).toBe(60);
      await cleanup();
      jest.mocked(AccessibilityInfo.isScreenReaderEnabled).mockImplementation(() => Promise.resolve(false));
      const screen = await open(straight);
      await measure(screen, 'stair-plan-view', 60);
      await press(screen, 'stair-delete');
      await scrollTo(screen, 200);
      expect(heightOf(screen, 'stair-plan-view')).toBe(60);
    });
  });

  it('keeps the status-bar inset above the row (content never slides under it)', async () => {
    const screen = await open(straight);
    expect(StyleSheet.flatten(screen.getByTestId('stair-top-bar').props.style).paddingTop).toBe(0);
  });
});
