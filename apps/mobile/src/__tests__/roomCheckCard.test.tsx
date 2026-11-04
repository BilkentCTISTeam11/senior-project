import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { ApiError } from '@keyif/api-client';
import { getCaptureKeyDef } from '@keyif/scene-schema';
import { ObjectTypePicker } from '../capture/ObjectTypePicker';
import { StyleSheet } from 'react-native';
import { RoomCheckCard } from '../rooms/RoomCheckCard';
import { captureCheckHighlight, captureCheckText } from '../rooms/captureCheckText';
import { changeCapturedObjectType, confirmCaptureCheck, roomsKey } from '../rooms/rooms.api';
import { openRoom } from '../rooms/openRoom';
import { announce } from '../ui/announceError';
import { queryClient } from '../api/queryClient';
import { toast } from '../ui';
import { MAX_FONT_SCALE } from '../ui/fontScale';
import i18n from '../i18n';
import { check, checks, document, room } from '../test-utils/roomCheckFixtures';

jest.mock('../rooms/rooms.api', () => ({ changeCapturedObjectType: jest.fn(), confirmCaptureCheck: jest.fn(), roomsKey: ['rooms'] }));
jest.mock('../ui/announceError', () => ({ announce: jest.fn(), announceError: jest.fn() }));
jest.mock('../rooms/openRoom', () => ({ openRoom: jest.fn() }));
jest.mock('react-native/Libraries/Components/Keyboard/KeyboardAvoidingView', () => ({ __esModule: true, default: jest.requireActual('react-native/Libraries/Components/View/View').default }));
const select = jest.fn();
const retry = jest.fn();
const props = () => ({ room: room(), document, timedOut: false, retry, onSelect: select });
beforeEach(async () => {
  jest.clearAllMocks(); await i18n.changeLanguage('en');
  jest.mocked(confirmCaptureCheck).mockResolvedValue(undefined);
  jest.mocked(changeCapturedObjectType).mockResolvedValue(undefined as never);
  jest.mocked(openRoom).mockResolvedValue(undefined);
  jest.spyOn(queryClient, 'invalidateQueries').mockResolvedValue(undefined);
  jest.spyOn(toast, 'show').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

test('null hides the card; pending shows spinner then retry; validated and rejected have no actions', async () => {
  const p = props();
  const screen = await render(<RoomCheckCard {...p} room={room([], null)} />);
  expect(screen.queryByTestId('room-check-card')).toBeNull();
  await screen.rerender(<RoomCheckCard {...p} room={room([], 'PENDING')} />);
  expect(screen.getByText('Checking your room…')).toBeTruthy();
  expect(screen.getByLabelText(i18n.t('common.loading'))).toBeTruthy();
  await screen.rerender(<RoomCheckCard {...p} room={room([], 'PENDING')} timedOut />);
  expect(screen.queryByLabelText(i18n.t('common.loading'))).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: 'Retry' }));
  expect(retry).toHaveBeenCalledTimes(1);
  for (const status of ['VALIDATED', 'REJECTED'] as const) {
    await screen.rerender(<RoomCheckCard {...p} room={room([], status)} />);
    expect(screen.getByText(i18n.t(status === 'VALIDATED' ? 'roomCheck.validated' : 'roomCheck.rejected'))).toBeTruthy();
    expect(screen.queryAllByRole('button')).toHaveLength(0);
  }
});

test('ASK rows, INFO notes, hidden errors, collapsed confirmed questions, cap and plurals', async () => {
  const items = [checks[0]!, checks[3]!, check('CHECK_ERROR', undefined, {}, { severity: 'INFO' }), check('future'), check('old', undefined, {}, { confirmedAt: 'today' })];
  const p = props();
  const screen = await render(<RoomCheckCard {...p} room={room(items)} />);
  expect(screen.getByRole('header', { name: 'Notes' })).toBeTruthy();
  expect(screen.getAllByTestId(/^room-check-/)).toHaveLength(3); // card and two questions
  expect(screen.getByText('1 confirmed')).toBeTruthy();
  expect(screen.queryByText('CHECK_ERROR')).toBeNull();
  expect(screen.queryByTestId('room-check-old:room:')).toBeNull();
  expect(screen.getByRole('button', { name: 'Looks right: Part of this scan needs a check. Does it look right?' })).toBeTruthy();
  const capped = [...items, ...Array.from({ length: 45 }, (_, index) => check(`old${index}`, undefined, {}, { confirmedAt: 'today' }))];
  await screen.rerender(<RoomCheckCard {...p} room={room(capped)} />);
  expect(screen.getByText('Confirmed')).toBeTruthy();
  expect(screen.queryByText('46 confirmed')).toBeNull();
  expect(i18n.t('roomCheck.confirmed', { count: 2 })).toBe('2 confirmed');
});

test('selects a 44pt row on press/focus, announces selection with text, and labels all actions with the sentence', async () => {
  const p = props(); const item = checks[2]!;
  const sentence = captureCheckText(item, document, i18n.t, 'en');
  const screen = await render(<RoomCheckCard {...p} room={room([item])} />);
  const row = screen.getByTestId(`room-check-${item.key}`);
  expect(StyleSheet.flatten(row.props.style).minHeight).toBe(44);
  await fireEvent.press(row); expect(select).toHaveBeenCalledWith(item);
  await fireEvent(row, 'focus'); expect(select).toHaveBeenCalledTimes(2);
  await screen.rerender(<RoomCheckCard {...p} room={room([item])} selectedKey={item.key} />);
  expect(screen.getByTestId(`room-check-${item.key}`).props.accessibilityState.selected).toBe(true);
  expect(screen.getByText('Shown in the plan')).toBeTruthy();
  expect(screen.getByText(sentence).props.maxFontSizeMultiplier).toBe(MAX_FONT_SCALE);
  expect(screen.getByRole('button', { name: `Fix in editor: ${sentence}` })).toBeTruthy();
  expect(screen.getByText('In the editor, open Room → Openings.')).toBeTruthy();
  expect(captureCheckHighlight(item)).toMatchObject({ highlightOpeningId: 'door' });
  expect(captureCheckHighlight(checks[1])).toMatchObject({ highlightCorner: 0 });
  expect(captureCheckHighlight(checks[5])).toMatchObject({ highlightStructureId: 'wall' });
  expect(captureCheckHighlight(checks[6])).toMatchObject({ highlightObjectId: 'lamp' });
});

test('confirms with this report revision, disables actions in flight and allows another confirmation', async () => {
  let finish!: () => void;
  jest.mocked(confirmCaptureCheck).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  const screen = await render(<RoomCheckCard {...props()} room={room([checks[0]!, checks[2]!])} />);
  await fireEvent.press(screen.getAllByRole('button', { name: /^Looks right:/ })[0]!);
  expect(confirmCaptureCheck).toHaveBeenCalledWith('room', checks[0]!.key, room().captureReport!.checkedAt);
  expect(screen.getAllByRole('button', { name: /^(Looks right|Fix in editor):/ }).every((button) => button.props.accessibilityState.disabled)).toBe(true);
  await act(async () => finish());
  await fireEvent.press(screen.getAllByRole('button', { name: /^Looks right:/ })[1]!);
  expect(confirmCaptureCheck).toHaveBeenLastCalledWith('room', checks[2]!.key, room().captureReport!.checkedAt);
});

test.each([[409, 'CAPTURE_REPORT_CHANGED'], [404, 'NOT_FOUND']] as const)('confirm %i refetches the prefix; only 409 announces a changed report', async (status, code) => {
  jest.mocked(confirmCaptureCheck).mockRejectedValueOnce(new ApiError(status, code, 'changed'));
  const screen = await render(<RoomCheckCard {...props()} room={room([checks[0]!])} />);
  await fireEvent.press(screen.getByRole('button', { name: /^Looks right:/ }));
  await waitFor(() => expect(queryClient.invalidateQueries).toHaveBeenCalledWith({ queryKey: roomsKey }));
  expect(toast.show).not.toHaveBeenCalled();
  if (status === 409) expect(screen.getByText(i18n.t('roomCheck.reportChanged'))).toBeTruthy();
  else expect(screen.queryByText(i18n.t('roomCheck.reportChanged'))).toBeNull();
});

test('fix is available only for ceiling, opening and wall thickness checks; unfixable checks have the rescan note', async () => {
  const screen = await render(<RoomCheckCard {...props()} />);
  expect(screen.getAllByRole('button', { name: /^Fix in editor:/ })).toHaveLength(4);
  expect(screen.getAllByText(i18n.t('roomCheck.rescan'))).toHaveLength(3);
  for (const sentence of checks.filter((item) => item.code.startsWith('OBJECT_') || item.code === 'CORNER_ANGLE').map((item) => captureCheckText(item, document, i18n.t, 'en'))) {
    expect(screen.queryByRole('button', { name: `Fix in editor: ${sentence}` })).toBeNull();
  }
  await fireEvent.press(screen.getAllByRole('button', { name: /^Fix in editor:/ })[0]!);
  expect(openRoom).toHaveBeenCalledWith(expect.objectContaining({ id: 'room', name: 'Living room' }), false, { panel: 'dimensions', focus: undefined });
});

test.each([false, true])('anchor Change type uses shared picker and handles ROOM_CHANGED=%s', async (conflict) => {
  if (conflict) jest.mocked(changeCapturedObjectType).mockRejectedValueOnce(new ApiError(409, 'ROOM_CHANGED', 'changed'));
  const screen = await render(<RoomCheckCard {...props()} room={room([checks[8]!])} />);
  await fireEvent.press(screen.getByRole('button', { name: /^Change type:/ }));
  await fireEvent.changeText(screen.getByTestId('capture-object-search'), 'sofa');
  await fireEvent.press(screen.getByTestId('capture-object-option-search-seating.sofa'));
  await fireEvent.press(screen.getByRole('button', { name: i18n.t('capture.native.done') }));
  expect(changeCapturedObjectType).toHaveBeenCalledWith('room', 'lamp', 'seating.sofa');
  await waitFor(() => expect(screen.queryByTestId('capture-object-search')).toBeNull());
  if (conflict) {
    expect(queryClient.invalidateQueries).toHaveBeenCalledWith({ queryKey: roomsKey });
    expect(screen.getByText(i18n.t('roomCheck.roomChanged'))).toBeTruthy();
    expect(announce).toHaveBeenLastCalledWith(i18n.t('roomCheck.roomChanged'));
  }
});


test('unknown questions can be confirmed and a full page with none confirmed does not invent confirmations', async () => {
  const unknown = check('FUTURE_CODE');
  const screen = await render(<RoomCheckCard {...props()} room={room([unknown])} />);
  await fireEvent.press(screen.getByRole('button', { name: /^Looks right:/ }));
  expect(confirmCaptureCheck).toHaveBeenCalledWith('room', unknown.key, room().captureReport!.checkedAt);
  await screen.rerender(<RoomCheckCard {...props()} room={room(Array.from({ length: 50 }, (_, index) => check(`FUTURE_${index}`)))} />);
  expect(screen.queryByText('Confirmed')).toBeNull();
});

test('saved-room type picker never offers unknown, openings or surface keys, including Restore', async () => {
  const screen = await render(<ObjectTypePicker original={{ ...document.capturedObjects[0]!, category: 'unknown', rawCategory: 'unknown' }}
    category="structure.column" disabled={false} onChange={jest.fn()} />);
  expect(screen.queryByTestId('capture-object-restore')).toBeNull();
  for (const query of ['unknown', 'door', 'wall', 'floor', 'ceiling', 'sofa']) {
    await fireEvent.changeText(screen.getByTestId('capture-object-search'), query);
    for (const row of screen.queryAllByTestId(/^capture-object-option-/)) {
      const key = row.props.testID.replace(/^capture-object-option-(suggest|structure|search)-/, '');
      expect(key).not.toBe('unknown');
      expect(['opening', 'surface']).not.toContain(getCaptureKeyDef(key)?.role);
    }
  }
});


test('only the row selects: confirm, fix and change type never select or scroll', async () => {
  const screen = await render(<RoomCheckCard {...props()} />);
  await fireEvent.press(screen.getAllByRole('button', { name: /^Looks right:/ })[0]!);
  await fireEvent.press(screen.getAllByRole('button', { name: /^Fix in editor:/ })[0]!);
  await fireEvent.press(screen.getAllByRole('button', { name: /^Change type:/ })[0]!);
  expect(select).not.toHaveBeenCalled();
});

test('native status transitions, timeout and stale-report notices call announce', async () => {
  const p = props();
  const screen = await render(<RoomCheckCard {...p} room={room([], 'PENDING')} />);
  expect(announce).not.toHaveBeenCalled();
  await screen.rerender(<RoomCheckCard {...p} room={room([], 'PENDING')} timedOut />);
  expect(announce).toHaveBeenLastCalledWith(i18n.t('roomCheck.timeout'));
  await screen.rerender(<RoomCheckCard {...p} room={room([], 'VALIDATED')} />);
  expect(announce).toHaveBeenLastCalledWith(i18n.t('roomCheck.validated'));
  await screen.rerender(<RoomCheckCard {...p} room={room([checks[0]!])} />);
  expect(announce).toHaveBeenLastCalledWith(i18n.t('roomCheck.questions'));
  jest.mocked(confirmCaptureCheck).mockRejectedValueOnce(new ApiError(409, 'CAPTURE_REPORT_CHANGED', 'changed'));
  await fireEvent.press(screen.getByRole('button', { name: /^Looks right:/ }));
  expect(announce).toHaveBeenLastCalledWith(i18n.t('roomCheck.reportChanged'));
});

test('selected room-level questions do not claim a highlight', async () => {
  const screen = await render(<RoomCheckCard {...props()} room={room([checks[0]!])} selectedKey={checks[0]!.key} />);
  expect(screen.queryByText('Shown in the plan')).toBeNull();
  expect(captureCheckHighlight(checks[0])).toBeUndefined();
  expect(captureCheckHighlight(checks[1])).toEqual({ highlightCorner: 0 });
  expect(captureCheckHighlight(check('FUTURE', { kind: 'ceilingArea', id: 'area' }))).toEqual({ highlightCeilingAreaId: 'area' });
});

test.each(['en', 'tr'] as const)('retype 400 errors are localized, visible in the picker and announced (%s)', async (locale) => {
  await i18n.changeLanguage(locale);
  const screen = await render(<RoomCheckCard {...props()} room={room([checks[8]!])} />);
  await fireEvent.press(screen.getByRole('button', { name: new RegExp(`^${i18n.t('roomCheck.changeType')}:`) }));
  await fireEvent.changeText(screen.getByTestId('capture-object-search'), 'sofa');
  await fireEvent.press(screen.getByTestId('capture-object-option-search-seating.sofa'));
  for (const [code, key] of [['RETYPE_ANCHOR', 'roomCheck.retypeAnchor'], ['RETYPE_KEY_INVALID', 'roomCheck.retypeKeyInvalid']]) {
    jest.mocked(changeCapturedObjectType).mockRejectedValueOnce(new ApiError(400, code!, 'server detail'));
    await fireEvent.press(screen.getByRole('button', { name: i18n.t('capture.native.done') }));
    expect(screen.getByText(i18n.t(key!))).toBeTruthy();
    expect(announce).toHaveBeenLastCalledWith(i18n.t(key!));
    expect(screen.getByTestId('capture-object-search')).toBeTruthy();
  }
  expect(toast.show).not.toHaveBeenCalled();
  expect(queryClient.invalidateQueries).not.toHaveBeenCalled();
});

test.each([undefined, 'CEILING'] as const)('MANUAL picker preserves effective ceiling anchor %s in every section including Restore', async (anchor) => {
  const original = { ...document.capturedObjects[0]!, source: 'MANUAL' as const, rawCategory: 'sofa', anchor };
  const screen = await render(<ObjectTypePicker original={original} category="lighting.spotlight" disabled={false} onChange={jest.fn()} />);
  expect(screen.queryByTestId('capture-object-restore')).toBeNull();
  for (const query of ['sofa', 'wall', 'light']) {
    await fireEvent.changeText(screen.getByTestId('capture-object-search'), query);
    for (const row of screen.queryAllByTestId(/^capture-object-option-/)) {
      const key = row.props.testID.replace(/^capture-object-option-(suggest|structure|search)-/, '');
      expect(getCaptureKeyDef(key)?.allowedAnchors).toContain('CEILING');
    }
  }
  expect(screen.getByTestId('capture-object-option-search-lighting.spotlight')).toBeTruthy();
});

test.each([
  ['CEILING_HEIGHT', 'dimensions', { kind: 'room' }, undefined],
  ['DOOR_WIDTH', 'openings', { kind: 'opening', id: 'door' }, 'door'],
  ['OPENING_ABOVE_CEILING', 'openings', { kind: 'opening', id: 'door' }, 'door'],
  ['WALL_THICKNESS', 'structures', { kind: 'structure', id: 'wall' }, 'wall'],
] as const)('Fix maps %s to its editor tab and focus', async (code, panel, target, focus) => {
  const item = check(code, target, {});
  const screen = await render(<RoomCheckCard {...props()} room={room([item])} />);
  await fireEvent.press(screen.getByRole('button', { name: /^Fix in editor:/ }));
  await waitFor(() => expect(openRoom).toHaveBeenCalledWith(expect.objectContaining({ id: 'room' }), false, { panel, focus }));
});
