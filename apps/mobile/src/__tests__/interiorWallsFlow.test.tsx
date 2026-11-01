import { act, render } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { wallsOf } from '@keyif/scene-engine';
import AsyncStorage from '@react-native-async-storage/async-storage';
import CaptureReview from '../app/rooms/capture-review';
import { client, useMe } from '../api/client';
import { useSession } from '../auth/session';
import { buildCapturePayload, isInteriorWallRejection, saveCapture, warningsWithInteriorDrops, withoutInteriorWalls } from '../capture/flow';
import { discardCapture, reviewCapture, useCaptureStore } from '../capture/store';
import { readCaptureSummaries } from '../capture/summaryStorage';
import type { CaptureRoomInput } from '../capture/types';
import { createDesign } from '../rooms/rooms.api';
import { FloorPlanCanvas } from '../rooms/FloorPlanCanvas';
import { toast } from '../ui/Toast';
import { ApiError } from '@keyif/api-client';
import i18n from '../i18n';
import { partitionScan } from '../test-utils/interiorWallScan';

jest.mock('expo-router', () => ({
  router: { replace: jest.fn(), push: jest.fn(), back: jest.fn() },
  Redirect: () => null,
  useLocalSearchParams: jest.fn(() => ({})),
}));
jest.mock('../api/client', () => ({ useMe: jest.fn(), client: { POST: jest.fn() } }));
jest.mock('../api/queryClient', () => ({
  queryClient: { invalidateQueries: jest.fn().mockResolvedValue(undefined), clear: jest.fn() },
}));
jest.mock('../rooms/rooms.api', () => ({ createDesign: jest.fn(), refreshRooms: jest.fn().mockResolvedValue(undefined) }));
jest.mock('../rooms/FloorPlanCanvas', () => ({ FloorPlanCanvas: jest.fn(() => null) }));
jest.mock('react-native-gesture-handler', () => jest.requireActual('../test-utils/gestureMocks').gestureHandlerMock());
jest.mock('react-native-reanimated', () => jest.requireActual('../test-utils/gestureMocks').reanimatedMock());
jest.mock('react-native-worklets', () => jest.requireActual('../test-utils/gestureMocks').workletsMock());
jest.mock('../capabilities', () => ({ capabilityClass: 'A' }));

const consent = { type: 'CAPTURE', grantedAt: '2026-10-08', withdrawnAt: null, textVersion: 4 };
const created = { data: { id: 'room' }, response: { ok: true, status: 201 } };
const refused = (code: string, details?: unknown, message = 'Refused.') =>
  ({ error: { statusCode: 400, code, message, ...(details ? { details } : {}) }, response: { ok: false, status: 400 } });
const renderReview = () => render(<SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, right: 0, bottom: 0, left: 0 } }}>
  <CaptureReview />
</SafeAreaProvider>);
/** An outer door on the west wall, centred where the partition meets it (z = 2). */
function doorAtFoot(input: CaptureRoomInput): CaptureRoomInput['openings'][number] {
  const west = wallsOf(input.floorPolygon).find((wall) => wall.start[0] === 0 && wall.end[0] === 0)!;
  return { type: 'DOOR', wallIndex: west.index, width: 0.9, height: 2.1, sillHeight: 0, swing: 'NONE', offset: Math.abs(2 - west.start[1]) - 0.45 };
}
const bodyOf = (call: number) => (client.POST as jest.Mock).mock.calls[call]![1].body;
/** A confirmed (manual) column, so the payload also carries an object-derived structure. */
const manualColumn: CaptureRoomInput['capturedObjects'][number] = { category: 'structure.column', source: 'MANUAL', width: 0.4, depth: 0.4, height: 2.7,
  position: { x: 5, y: 0, z: 3 }, rotationY: 0, visible: true, userCorrected: false };

beforeAll(async () => { await i18n.changeLanguage('en'); });
beforeEach(async () => {
  jest.clearAllMocks();
  await AsyncStorage.clear();
  discardCapture();
  useSession.setState({ status: 'authenticated', principal: { id: 'customer', role: 'END_USER', email: 'capture@test.local' } });
  (useMe as jest.Mock).mockReturnValue({ data: { role: 'END_USER', entitlements: { captureEnabled: true }, consents: [consent] }, isPending: false, isError: false });
  (client.POST as jest.Mock).mockResolvedValue(created);
  (createDesign as jest.Mock).mockResolvedValue({ id: 'design' });
});

describe('P3-2g §6.1 payload', () => {
  it('sends the hosts first, then object structures, and the structure openings; a misfit kind is left out', () => {
    reviewCapture(partitionScan(), true, 'Partition');
    const state = useCaptureStore.getState();
    const input = { ...state.input!, capturedObjects: [manualColumn],
      structureOpenings: state.input!.structureOpenings!.map((opening) => ({ ...opening, kind: 'WINDOW' as const })) };
    const { payload, interiorDropped, hostIds } = buildCapturePayload({ input, meta: null, level: null, saveColors: false });
    expect(payload.structures!.map((structure) => structure.id)).toEqual(['w-0', 's-0']);
    expect(payload.structureOpenings).toEqual([expect.objectContaining({ structureId: 'w-0', type: 'DOOR', captureConfidence: 'high' })]);
    expect(payload.structureOpenings![0]).not.toHaveProperty('kind');
    expect(interiorDropped).toEqual([]);
    expect(hostIds).toEqual(['w-0']);
    // No interior walls: neither key is sent (an API without P3-2g never sees them).
    const plain = buildCapturePayload({ input: { ...input, capturedObjects: [], structures: [], structureOpenings: [] }, meta: null, level: null, saveColors: false });
    expect(plain.payload).not.toHaveProperty('structures');
    expect(plain.payload).not.toHaveProperty('structureOpenings');
  });

  it('the defence re-check leaves out a host that now blocks an outer door and returns its openings', () => {
    reviewCapture(partitionScan(), true, 'Partition');
    const input = useCaptureStore.getState().input!;
    const { payload, interiorDropped, hostIds } = buildCapturePayload({ input: { ...input, openings: [doorAtFoot(input)] }, meta: null, level: null, saveColors: false });
    expect(payload).not.toHaveProperty('structures');
    expect(payload).not.toHaveProperty('structureOpenings');
    expect(interiorDropped).toEqual([{ type: 'DOOR', width: 0.9, reason: 'INTERIOR_WALL', hostIssue: 'BLOCKS_OPENING' }]);
    expect(hostIds).toEqual([]);
  });

  it('a ceiling lowered below a host door clamps the door, which is still sent; under 0.3 m it drops as FIT', () => {
    reviewCapture(partitionScan(), true, 'Partition');
    const input = useCaptureStore.getState().input!;
    const lowered = buildCapturePayload({ input: { ...input, ceilingHeight: 2 }, meta: null, level: null, saveColors: false });
    expect(lowered.payload.structureOpenings).toEqual([expect.objectContaining({ type: 'DOOR', height: 2 })]);
    expect(lowered.interiorDropped).toEqual([]);
    const window = { ...input.structureOpenings![0]!, type: 'WINDOW' as const, sillHeight: 1.8, height: 1 };
    const tiny = buildCapturePayload({ input: { ...input, ceilingHeight: 2, structureOpenings: [window] }, meta: null, level: null, saveColors: false });
    expect(tiny.payload).not.toHaveProperty('structureOpenings');
    expect(tiny.interiorDropped).toEqual([{ type: 'WINDOW', width: 0.9, reason: 'INTERIOR_WALL', hostIssue: 'FIT' }]);
  });

  it('saveCapture stores the re-check drops in the summary and toasts them', async () => {
    const show = jest.spyOn(toast, 'show');
    reviewCapture(partitionScan(), true, 'Partition');
    const input = useCaptureStore.getState().input!;
    useCaptureStore.setState({ input: { ...input, openings: [doorAtFoot(input)] }, openingEdited: [true], meta: { objects: [], openings: [{}] } });
    expect(await saveCapture()).toBe('design');
    expect(bodyOf(0)).not.toHaveProperty('structureOpenings');
    expect(show).toHaveBeenCalledWith('1 interior-wall opening could not be saved.');
    expect(i18n.t('capture.openings.interiorDroppedToast', { count: 2 })).toBe('2 interior-wall openings could not be saved.');
    expect(i18n.t('capture.warnings.INTERIOR_OPENINGS', { count: 1 })).toBe('1 opening was placed on an interior wall.');
    expect(i18n.t('capture.warnings.INTERIOR_OPENINGS', { count: 3 })).toBe('3 openings were placed on interior walls.');
    expect(i18n.getFixedT('tr')('capture.warnings.INTERIOR_OPENINGS', { count: 1 })).toBe('1 açıklık iç duvarlara yerleştirildi.');
    const [summary] = await readCaptureSummaries('customer');
    expect(summary!.warnings).toEqual([{ code: 'OPENINGS_DROPPED', params: { count: 1, items: [{ type: 'DOOR', width: 0.9, reason: 'INTERIOR_WALL', hostIssue: 'BLOCKS_OPENING' }] } }]);
  });
});

describe('P3-2g §6.4 single-room fallback', () => {
  const start = () => {
    reviewCapture(partitionScan(), true, 'Partition');
    const state = useCaptureStore.getState();
    useCaptureStore.setState({ input: { ...state.input!, capturedObjects: [manualColumn] }, objectEdited: [false], typeConfirmed: [false], structureOptOut: [false], meta: { ...state.meta!, objects: [{ manual: true }] } });
  };
  it('a 400 STRUCTURE_OPENING_INVALID retries once without the hosts and openings, keeping the object structures', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    start();
    (client.POST as jest.Mock).mockResolvedValueOnce(refused('STRUCTURE_OPENING_INVALID')).mockResolvedValueOnce(created);
    expect(await saveCapture()).toBe('design');
    expect(client.POST).toHaveBeenCalledTimes(2);
    expect(bodyOf(0).structureOpenings).toHaveLength(1);
    expect(bodyOf(1)).not.toHaveProperty('structureOpenings');
    expect(bodyOf(1).structures.map((structure: { id: string }) => structure.id)).toEqual(['s-0']);
    expect(warn).toHaveBeenCalledWith(expect.any(String), 'STRUCTURE_OPENING_INVALID');
    const [summary] = await readCaptureSummaries('customer');
    expect(summary!.warnings).toContainEqual({ code: 'OPENINGS_DROPPED', params: { count: 1, items: [{ type: 'DOOR', width: 0.9, reason: 'INTERIOR_WALL', hostIssue: 'API' }] } });
    expect(summary!.warnings.some((warning) => warning.code === 'INTERIOR_OPENINGS')).toBe(false);
    warn.mockRestore();
  });
  it('an API without P3-2g (non-whitelisted property) also retries', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    start();
    (client.POST as jest.Mock).mockResolvedValueOnce(refused('VALIDATION_FAILED', ['property structureOpenings should not exist'])).mockResolvedValueOnce(created);
    expect(await saveCapture()).toBe('design');
    expect(bodyOf(1)).not.toHaveProperty('structureOpenings');
    // Another shape of the same refusal (a plain Nest 400), and a document-schema issue on the structures.
    expect(isInteriorWallRejection(new ApiError(400, 'BAD_REQUEST', 'property structureOpenings should not exist'))).toBe(true);
    expect(isInteriorWallRejection(new ApiError(400, 'VALIDATION_FAILED', 'Invalid room document.', [{ path: ['structureOpenings', 0, 'width'], message: 'Too small' }]))).toBe(true);
    expect(isInteriorWallRejection(new ApiError(400, 'VALIDATION_FAILED', 'Invalid room document.', [{ path: ['openings', 0, 'width'], message: 'Too small' }]))).toBe(false);
    expect(isInteriorWallRejection(new ApiError(400, 'BAD_REQUEST', 'property name should not exist'))).toBe(false);
    expect(isInteriorWallRejection(new ApiError(400, 'POLYGON_INVALID', 'Bad polygon.'))).toBe(false);
  });
  it('VALIDATION_FAILED without structure details does not retry', async () => {
    start();
    (client.POST as jest.Mock).mockResolvedValueOnce(refused('VALIDATION_FAILED', ['name must be shorter than or equal to 80 characters']));
    await expect(saveCapture()).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(client.POST).toHaveBeenCalledTimes(1);
  });
  it('a non-structure 400 does not retry; the retry happens at most once', async () => {
    start();
    (client.POST as jest.Mock).mockResolvedValueOnce(refused('POLYGON_INVALID'));
    await expect(saveCapture()).rejects.toMatchObject({ code: 'POLYGON_INVALID' });
    expect(client.POST).toHaveBeenCalledTimes(1);
    jest.clearAllMocks();
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    (client.POST as jest.Mock).mockResolvedValue(refused('STRUCTURE_INVALID'));
    await expect(saveCapture()).rejects.toMatchObject({ code: 'STRUCTURE_INVALID' });
    expect(client.POST).toHaveBeenCalledTimes(2);
  });
  it('withoutInteriorWalls is null when there is nothing to remove; warnings move counts', () => {
    expect(withoutInteriorWalls({ structures: [{ id: 's-0', kind: 'COLUMN', shape: 'RECT', x: 1, z: 1, width: 0.4, depth: 0.4, rotationY: 0 }] }, [])).toBeNull();
    expect(warningsWithInteriorDrops([{ code: 'INTERIOR_OPENINGS', params: { count: 2 } }], [{ type: 'DOOR', width: 0.9, reason: 'INTERIOR_WALL', hostIssue: 'API' }]))
      .toEqual([{ code: 'OPENINGS_DROPPED', params: { count: 1, items: [{ type: 'DOOR', width: 0.9, reason: 'INTERIOR_WALL', hostIssue: 'API' }] } }, { code: 'INTERIOR_OPENINGS', params: { count: 1 } }]);
  });
});

describe('P3-2g §6.2–6.3 single-room review', () => {
  const lastPlan = () => (FloorPlanCanvas as unknown as jest.Mock).mock.calls.filter((call) => !('offsetDimension' in (call[0] ?? {}))).at(-1)![0];
  it('draws every structure opening on a structure the plan gets, and lists them read-only', async () => {
    reviewCapture(partitionScan(), true, 'Partition');
    const state = useCaptureStore.getState();
    useCaptureStore.setState({ input: { ...state.input!, capturedObjects: [manualColumn] }, objectEdited: [false], typeConfirmed: [false], structureOptOut: [false], meta: { ...state.meta!, objects: [{ manual: true }] } });
    const screen = await renderReview();
    const props = lastPlan();
    expect(props.structures.map((structure: { id: string }) => structure.id)).toEqual(['w-0', 's-0']);
    expect(props.structureOpenings).toHaveLength(1);
    for (const opening of props.structureOpenings) expect(props.structures.map((structure: { id: string }) => structure.id)).toContain(opening.structureId);
    expect(props.document.structures).toEqual(props.structures);
    expect(screen.getByText(i18n.t('capture.openings.interiorTitle'))).toBeTruthy();
    expect(screen.getByTestId('capture-interior-opening-0').props.children).toBe('Door · 0.90 m · interior wall 1');
    expect(screen.getByText(i18n.t('capture.openings.interiorNote'))).toBeTruthy();
    expect(screen.getByText(i18n.t('capture.warnings.INTERIOR_OPENINGS', { count: 1 }))).toBeTruthy();
  });
  it('an outer door at a host\'s foot blocks Save with the STRUCTURE text; moving it clears the block', async () => {
    reviewCapture(partitionScan(), true, 'Partition');
    const screen = await renderReview();
    expect(screen.getByTestId('capture-save').props.accessibilityState.disabled).toBe(false);
    const input = useCaptureStore.getState().input!;
    const door = doorAtFoot(input);
    await act(() => { useCaptureStore.setState({ input: { ...input, openings: [door] }, openingEdited: [true], meta: { objects: [], openings: [{}] } }); });
    expect(screen.getByText(i18n.t('capture.openings.reasons.STRUCTURE'))).toBeTruthy();
    expect(screen.getByTestId('capture-openings-summary').props.children).toContain(i18n.t('capture.openings.reasons.STRUCTURE'));
    expect(screen.getByTestId('capture-save').props.accessibilityState.disabled).toBe(true);
    await act(() => { useCaptureStore.setState({ input: { ...input, openings: [{ ...door, offset: 0.2 }] } }); });
    expect(screen.queryByText(i18n.t('capture.openings.reasons.STRUCTURE'))).toBeNull();
    expect(screen.getByTestId('capture-save').props.accessibilityState.disabled).toBe(false);
  });
});
