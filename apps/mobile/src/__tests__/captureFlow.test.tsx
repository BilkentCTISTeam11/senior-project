import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { ApiError } from '@keyif/api-client';
import { effectiveOpeningKind } from '@keyif/scene-schema';
import { router, useLocalSearchParams } from 'expo-router';
import NewRoom from '../app/rooms/new';
import Capture from '../app/rooms/capture';
import CaptureReview from '../app/rooms/capture-review';
import Settings from '../app/settings/index';
import { useMe, client } from '../api/client';
import { useSession } from '../auth/session';
import * as captureNative from '../capture/capture';
import * as detectorModel from '../capture/detectorModel';
import { CaptureNormalizationError } from '../capture/types';
import type { CaptureScan } from '../capture/capture';
import * as rawScans from '../capture/rawScans';
import { Button, toast } from '../ui';
import { startCapture } from '../capture/capture';
import { createCaptureRoom, withdrawCaptureConsent } from '../capture/capture.api';
import { captureConsentRequiredVersion, captureEntry, captureErrorRoute, hasActiveCaptureConsent, hasCurrentCaptureConsent, saveCapture } from '../capture/flow';
import { acceptSuggestions, addOpening, applyObjectCorrection, discardCapture, mergeOpenings, reviewCapture, setObjectVisible, setSaveAsStructure, setSurfacePick, updateLevel, updateOpening, useCaptureStore } from '../capture/store';
import { capturedWalls } from '../rooms/configurator';
import { pendingPlacementsFor, resetPendingPlacementsForTests } from '../editor/pendingPlacements';
import { deriveLevelCandidate } from '../capture/levels';
import { normalizeCapture } from '../capture/normalizeCapture';
import { captureTransform, sampleScan, sampleScanV2 } from '../capture/sample';
import { createDesign } from '../rooms/rooms.api';
import { queryClient } from '../api/queryClient';
import { AccessibilityInfo, AppState, Platform, ScrollView, Share, type AppStateStatus } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as summaryStorage from '../capture/summaryStorage';
import { captureSummaryKey, readCaptureSummaries } from '../capture/summaryStorage';
import i18n, { CAPTURE_CONSENT_TEXT_VERSION } from '../i18n';
import * as consentCopy from '../i18n';
import { guidanceScan } from '../capture/__fixtures__/scanGuidance';
import { scanHints } from '../capture/scanHints';
import { MAX_FONT_SCALE } from '../ui/fontScale';
import { hintThresholds } from '../capture/hintThresholds';
import { architecture, edge, floorLevels, rectangle, region, salonStep } from '../capture/__fixtures__/floorArchitecture';
import { deriveFloorCandidates } from '../capture/floorCandidates';
import { roomInput, stubFloor } from '../capture/__fixtures__/floorPolygon';
import { confirmFloorStep, removeFloorStep, removeObject, undoFloorStep } from '../capture/store';

jest.mock('expo-router', () => ({
  router: { replace: jest.fn(), push: jest.fn(), back: jest.fn() },
  Redirect: () => null,
  useLocalSearchParams: jest.fn(() => ({})),
}));
jest.mock('../api/client', () => ({ useMe: jest.fn(), client: { POST: jest.fn() } }));
jest.mock('../api/queryClient', () => ({
  queryClient: { invalidateQueries: jest.fn().mockResolvedValue(undefined), clear: jest.fn() },
}));
jest.mock('../rooms/rooms.api', () => ({
  createDesign: jest.fn(),
  refreshRooms: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../rooms/FloorPlanCanvas', () => ({ FloorPlanCanvas: jest.fn(() => null) }));
// P3-5a: the capture screen reads the home it resumes (`useHome`); these tests never resume one and most render without a query client.
jest.mock('../capture/homeCapture.api', () => ({
  ...jest.requireActual('../capture/homeCapture.api'),
  useHome: jest.fn(() => ({ data: undefined, isError: false, refetch: jest.fn() })),
}));
// P3-2f7c: the editor's sheet has a GestureHandlerRootView and an animated view inside its Modal.
jest.mock('react-native-gesture-handler', () => jest.requireActual('../test-utils/gestureMocks').gestureHandlerMock());
jest.mock('react-native-reanimated', () => jest.requireActual('../test-utils/gestureMocks').reanimatedMock());
jest.mock('react-native-worklets', () => jest.requireActual('../test-utils/gestureMocks').workletsMock());

/** The last render of the review plan; the opening editor's live preview (P3-2f6b) is the canvas with `offsetDimension`. */
const reviewPlan = (mock: jest.Mock) => mock.mock.calls.filter((call) => !('offsetDimension' in (call[0] ?? {}))).at(-1);
jest.mock('../capabilities', () => ({ capabilityClass: 'A' }));
jest.mock('../ui', () => {
  const ui = jest.requireActual('../ui');
  const React = jest.requireActual('react');
  return {
    ...ui,
    // Preserve the actual UI while exposing the rendered callback for a same-frame tap burst.
    Button: jest.fn((props: Parameters<typeof Button>[0]) => React.createElement(ui.Button, props)),
  };
});
const me = (
  enabled = true,
  consents: { type: string; grantedAt: string; withdrawnAt: string | null; textVersion: number | null }[] = [],
) => ({
  data: { role: 'END_USER', entitlements: { captureEnabled: enabled }, consents },
  isPending: false,
  isError: false,
});
const renderScreen = (Component: typeof Capture) =>
  render(
    <SafeAreaProvider
      initialMetrics={{
        frame: { x: 0, y: 0, width: 390, height: 844 },
        insets: { top: 0, right: 0, bottom: 0, left: 0 },
      }}
    >
      <Component />
    </SafeAreaProvider>,
  );
const consent = { type: 'CAPTURE', grantedAt: '2026-10-08', withdrawnAt: null, textVersion: 4 };
beforeAll(async () => {
  await i18n.changeLanguage('en');
});
beforeEach(() => {
  jest.clearAllMocks();
  AppState.currentState = 'active';
  discardCapture();
  useSession.setState({
    status: 'authenticated',
    principal: { id: 'customer', role: 'END_USER', email: 'capture@test.local' },
  });
  (useMe as jest.Mock).mockReturnValue(me());
  (useLocalSearchParams as jest.Mock).mockReturnValue({});
  (client.POST as jest.Mock).mockResolvedValue({
    data: { id: 'room' },
    response: { ok: true, status: 201 },
  });
  (createDesign as jest.Mock).mockResolvedValue({ id: 'design' });
});
it.each(['A', 'B', 'C'] as const)('entry visibility respects class %s and plan', (capability) => {
  expect(captureEntry(capability, true)).toBe(
    capability === 'A' ? 'capture' : capability === 'B' ? 'depth' : 'hidden',
  );
  expect(captureEntry(capability, false)).toBe(
    capability === 'A' ? 'premium' : capability === 'B' ? 'depth' : 'hidden',
  );
});
it('shows a premium card and opens plans without scanning; premium enters with place intact', async () => {
  (useMe as jest.Mock).mockReturnValue(me(false));
  const screen = await renderScreen(NewRoom);
  expect(screen.getByText('Available on Premium')).toBeTruthy();
  await fireEvent.press(screen.getByTestId('rooms-new-capture'));
  expect(router.push).toHaveBeenCalledWith('/plans?reason=capture');
  (useMe as jest.Mock).mockReturnValue(me());
  (useLocalSearchParams as jest.Mock).mockReturnValue({
    place: '11111111-1111-4111-8111-111111111111',
  });
  await screen.rerender(
    <SafeAreaProvider
      initialMetrics={{
        frame: { x: 0, y: 0, width: 390, height: 844 },
        insets: { top: 0, right: 0, bottom: 0, left: 0 },
      }}
    >
      <NewRoom />
    </SafeAreaProvider>,
  );
  await fireEvent.press(screen.getByTestId('rooms-new-capture'));
  expect(router.push).toHaveBeenCalledWith(
    '/rooms/capture?place=11111111-1111-4111-8111-111111111111',
  );
});
it('requires consent before sample; active consent skips checkbox and withdrawn consent asks again', async () => {
  const screen = await renderScreen(Capture);
  expect(screen.getByTestId('capture-sample').props.accessibilityState.disabled).toBe(true);
  await fireEvent.press(screen.getByTestId('capture-consent'));
  await fireEvent.press(screen.getByTestId('capture-sample'));
  expect(useCaptureStore.getState().consent).toBe(true);
  expect(useCaptureStore.getState().input?.capturedObjects).toHaveLength(2);
  expect(router.replace).toHaveBeenCalledWith('/rooms/capture-review');
  expect(hasActiveCaptureConsent([consent])).toBe(true);
  expect(hasActiveCaptureConsent([{ ...consent, withdrawnAt: 'now' }])).toBe(false);
});
it('active consent permits a sample without a new grant', async () => {
  (useMe as jest.Mock).mockReturnValue(me(true, [consent]));
  const screen = await renderScreen(Capture);
  expect(screen.queryByTestId('capture-consent')).toBeNull();
  await fireEvent.press(screen.getByTestId('capture-sample'));
  expect(useCaptureStore.getState().consent).toBe(false);
});
it('rejects native scanning with UNSUPPORTED when the dev client has no module', async () => {
  await expect(startCapture()).rejects.toMatchObject({ code: 'UNSUPPORTED' });
});

const storedScan = {
  id: '1791547200000-AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE',
  createdAt: '2026-10-09T12:00:00.000Z',
  bytes: 1024,
};
it('carries the stored native scan id into review without retaining raw JSON', async () => {
  const native = jest
    .spyOn(captureNative, 'startCapture')
    .mockResolvedValue({ scan: sampleScanV2(), rawScan: storedScan });
  try {
    const screen = await renderScreen(Capture);
    await fireEvent.press(screen.getByTestId('capture-consent'));
    await fireEvent.press(screen.getByTestId('capture-start'));
    expect(useCaptureStore.getState().rawScanId).toBe(storedScan.id);
    expect(useCaptureStore.getState()).not.toHaveProperty('rawScan');
    expect(router.replace).toHaveBeenCalledWith('/rooms/capture-review');
  } finally {
    native.mockRestore();
  }
});
it.each([1, 2])(
  'shares v%s as a file URL in a test build without keeping the raw result in state',
  async (version) => {
    const url = 'file:///room-scans/account/scan.json';
    const lookup = jest.spyOn(rawScans, 'roomScanFileURL').mockResolvedValue(url);
    const share = jest.spyOn(Share, 'share').mockResolvedValue({ action: Share.sharedAction });
    try {
      reviewCapture(version === 1 ? sampleScan() : sampleScanV2(), true, 'Raw scan', storedScan.id);
      expect(useCaptureStore.getState()).not.toHaveProperty('rawScan');
      const screen = await renderScreen(CaptureReview);
      expect(share).not.toHaveBeenCalled();
      await fireEvent.press(screen.getByTestId('capture-share-raw'));
      await waitFor(() => expect(share).toHaveBeenCalledWith({ url }));
      expect(lookup).toHaveBeenCalledWith('customer', storedScan.id);
      await act(() => discardCapture());
      expect(useCaptureStore.getState().rawScanId).toBeNull();
    } finally {
      lookup.mockRestore();
      share.mockRestore();
    }
  },
);
it('hides raw sharing in a Release build even with a stored file id (owner decision 2026-11-10)', async () => {
  const runtime = globalThis as typeof globalThis & { __DEV__: boolean };
  const previous = runtime.__DEV__;
  runtime.__DEV__ = false;
  const lookup = jest.spyOn(rawScans, 'roomScanFileURL');
  try {
    reviewCapture(sampleScanV2(), true, 'Raw scan', storedScan.id);
    const screen = await renderScreen(CaptureReview);
    expect(screen.queryByTestId('capture-share-raw')).toBeNull();
    expect(screen.getByTestId('capture-save')).toBeTruthy();
    expect(lookup).not.toHaveBeenCalled();
  } finally {
    runtime.__DEV__ = previous;
    lookup.mockRestore();
  }
});
it('hides raw sharing without a stored file id', async () => {
  reviewCapture(sampleScanV2(), true, 'No file', null);
  const screen = await renderScreen(CaptureReview);
  expect(screen.queryByTestId('capture-share-raw')).toBeNull();
  expect(useCaptureStore.getState().meta?.objects[0]?.sourceId).toBe('sofa');
});
it('shows the existing toast when review file sharing fails', async () => {
  reviewCapture(sampleScanV2(), true, 'Missing file', storedScan.id);
  const lookup = jest.spyOn(rawScans, 'roomScanFileURL').mockRejectedValue({ code: 'NOT_FOUND' });
  const show = jest.spyOn(toast, 'show').mockImplementation(() => {});
  try {
    const screen = await renderScreen(CaptureReview);
    await fireEvent.press(screen.getByTestId('capture-share-raw'));
    await waitFor(() => expect(show).toHaveBeenCalledWith(i18n.t('common.error')));
  } finally {
    lookup.mockRestore();
    show.mockRestore();
  }
});
it.each([true, false])(
  'adds the kept-file hint on a normalizer failure only when a file was stored: %s',
  async (kept) => {
    const native = jest.spyOn(captureNative, 'startCapture').mockResolvedValue({
      scan: { ...sampleScanV2(), floors: [] },
      rawScan: kept ? storedScan : null,
    });
    const show = jest.spyOn(toast, 'show').mockImplementation(() => {});
    try {
      const screen = await renderScreen(Capture);
      await fireEvent.press(screen.getByTestId('capture-consent'));
      await fireEvent.press(screen.getByTestId('capture-start'));
      await waitFor(() =>
        expect(screen.getByTestId('capture-error').props.children).toBe(
          i18n.t('capture.errors.NO_FLOOR') + (kept ? ` ${i18n.t('capture.rawScanKept')}` : ''),
        ),
      );
      expect(router.replace).not.toHaveBeenCalled();
      expect(useCaptureStore.getState().input).toBeNull();
    } finally {
      native.mockRestore();
      show.mockRestore();
    }
  },
);
it('clears rawScanId on an account switch without deleting the account files', () => {
  reviewCapture(sampleScanV2(), true, 'Kept', storedScan.id);
  const deletion = jest.spyOn(rawScans, 'deleteRoomScans');
  useSession.setState({ principal: { id: 'other', role: 'END_USER', email: 'other@test.local' } });
  expect(useCaptureStore.getState().rawScanId).toBeNull();
  expect(deletion).not.toHaveBeenCalled();
  deletion.mockRestore();
});

it.each(['CAMERA_DENIED', 'INTERRUPTED', 'BUSY', 'PROCESSING_FAILED'])(
  'shows the translated native %s error and permits retry',
  async (code) => {
    const native = jest.spyOn(captureNative, 'startCapture').mockRejectedValueOnce({ code });
    const show = jest.spyOn(toast, 'show').mockImplementation(() => {});
    const screen = await renderScreen(Capture);
    await fireEvent.press(screen.getByTestId('capture-consent'));
    await fireEvent.press(screen.getByTestId('capture-start'));
    await waitFor(() => expect(screen.getByTestId('capture-error').props.children).toBe(i18n.t(`capture.errors.${code}`)));
    expect(show).not.toHaveBeenCalled();
    expect(screen.getByTestId('capture-start').props.accessibilityState.disabled).toBe(false);
    expect(router.replace).not.toHaveBeenCalled();
    native.mockRestore();
    show.mockRestore();
  },
);
it('cancelling a native scan stays on consent without an error toast', async () => {
  const native = jest
    .spyOn(captureNative, 'startCapture')
    .mockRejectedValueOnce({ code: 'CANCELLED' });
  const show = jest.spyOn(toast, 'show').mockImplementation(() => {});
  const screen = await renderScreen(Capture);
  await fireEvent.press(screen.getByTestId('capture-consent'));
  await fireEvent.press(screen.getByTestId('capture-start'));
  await waitFor(() =>
    expect(screen.getByTestId('capture-start').props.accessibilityState.disabled).toBe(false),
  );
  expect(show).not.toHaveBeenCalled();
  expect(useCaptureStore.getState().input).toBeNull();
  expect(router.replace).not.toHaveBeenCalled();
  native.mockRestore();
  show.mockRestore();
});
it.each(['SCENE_TOO_LARGE', 'TOO_HOT', 'TRACKING_LOST'])(
  'shows the translated guidance for native %s and permits retry',
  async (code) => {
    const native = jest.spyOn(captureNative, 'startCapture').mockRejectedValueOnce({ code });
    const show = jest.spyOn(toast, 'show').mockImplementation(() => {});
    try {
      const screen = await renderScreen(Capture);
      await fireEvent.press(screen.getByTestId('capture-consent'));
      await fireEvent.press(screen.getByTestId('capture-start'));
      await waitFor(() => expect(screen.getByTestId('capture-error').props.children).toBe(i18n.t(`capture.errors.${code}`)));
    expect(show).not.toHaveBeenCalled();
      expect(screen.getByTestId('capture-start').props.accessibilityState.disabled).toBe(false);
      expect(router.replace).not.toHaveBeenCalled();
    } finally {
      native.mockRestore();
      show.mockRestore();
    }
  },
);
it('sets metadata on review, keeps visibility indices aligned, and clears metadata on discard', () => {
  const raw = sampleScanV2();
  raw.objects.unshift({
    ...raw.objects[0]!,
    identifier: 'invalid',
    dimensions: { x: 0.01, y: 1, z: 1 },
  });
  reviewCapture(raw, true, 'Metadata');
  const meta = useCaptureStore.getState().meta;
  expect(meta).toEqual(normalizeCapture(raw).meta);
  expect(meta?.objects.map((object) => object.sourceId)).toEqual(['sofa', 'table']);
  setObjectVisible(1, false);
  expect(useCaptureStore.getState().meta).toBe(meta);
  expect(useCaptureStore.getState().input?.capturedObjects[1]).toMatchObject({ visible: false });
  discardCapture();
  expect(useCaptureStore.getState().meta).toBeNull();
});
it.each(['confirmed', 'cancelled'] as const)(
  'ignores same-frame Start taps and keeps controls blocked until the scan is %s',
  async (outcome) => {
    let confirm!: (raw: CaptureScan) => void;
    let cancel!: (error: { code: string }) => void;
    const pending = new Promise<CaptureScan>((resolve, reject) => {
      confirm = resolve;
      cancel = reject;
    });
    const native = jest.spyOn(captureNative, 'startCapture').mockReturnValue(pending);
    const show = jest.spyOn(toast, 'show').mockImplementation(() => {});
    try {
      const screen = await renderScreen(Capture);
      await fireEvent.press(screen.getByTestId('capture-consent'));
      // Invoke the same rendered handlers before React can commit the busy state.
      const buttons = jest.mocked(Button).mock.calls.map(([props]) => props);
      const start = buttons.findLast((props) => props.testID === 'capture-start')!.onPress!;
      const sample = buttons.findLast((props) => props.testID === 'capture-sample')!.onPress!;
      await act(() => {
        start({} as Parameters<typeof start>[0]);
        start({} as Parameters<typeof start>[0]);
        sample({} as Parameters<typeof sample>[0]);
      });
      expect(native).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId('capture-start').props.accessibilityState).toMatchObject({
        busy: true,
        disabled: true,
      });
      expect(screen.getByTestId('capture-sample').props.accessibilityState.disabled).toBe(true);
      expect(useCaptureStore.getState().input).toBeNull();
      expect(router.replace).not.toHaveBeenCalled();
      expect(show).not.toHaveBeenCalled();
      await act(() => start({} as Parameters<typeof start>[0]));
      expect(native).toHaveBeenCalledTimes(1);
      await act(async () => {
        if (outcome === 'confirmed') confirm({ scan: sampleScan(), rawScan: null });
        else cancel({ code: 'CANCELLED' });
      });
      expect(screen.getByTestId('capture-start').props.accessibilityState).toMatchObject({
        busy: false,
        disabled: false,
      });
      expect(show).not.toHaveBeenCalled();
      if (outcome === 'confirmed') expect(router.replace).toHaveBeenCalledTimes(1);
      else expect(router.replace).not.toHaveBeenCalled();
      discardCapture();
      native.mockRejectedValueOnce({ code: 'CANCELLED' });
      await fireEvent.press(screen.getByTestId('capture-start'));
      expect(native).toHaveBeenCalledTimes(2);
      expect(screen.getByTestId('capture-start').props.accessibilityState.disabled).toBe(false);
    } finally {
      native.mockRestore();
      show.mockRestore();
    }
  },
);
it('discards a late native result after the account changes', async () => {
  let complete!: (raw: CaptureScan) => void;
  const native = jest.spyOn(captureNative, 'startCapture').mockReturnValueOnce(
    new Promise<CaptureScan>((resolve) => {
      complete = resolve;
    }),
  );
  const screen = await renderScreen(Capture);
  await fireEvent.press(screen.getByTestId('capture-consent'));
  await fireEvent.press(screen.getByTestId('capture-start'));
  await act(async () => {
    useSession.setState({
      principal: { id: 'another-customer', role: 'END_USER', email: 'another@test.local' },
    });
    complete({ scan: sampleScan(), rawScan: null });
  });
  expect(useCaptureStore.getState().input).toBeNull();
  expect(useCaptureStore.getState().rawScanId).toBeNull();
  expect(router.replace).not.toHaveBeenCalled();
  native.mockRestore();
});
it.each([1, 2])(
  'review v%s edits visibility, name and ceiling; saves only geometry and keeps place',
  async (version) => {
    reviewCapture(
      version === 1 ? sampleScan() : sampleScanV2(),
      true,
      'Scanned room',
      storedScan.id,
    );
    (useLocalSearchParams as jest.Mock).mockReturnValue({
      place: '11111111-1111-4111-8111-111111111111',
    });
    const screen = await renderScreen(CaptureReview);
    expect(screen.getByTestId('capture-counts').props.children).toBe(
      '4 walls · 3 openings · 2 furniture items',
    );
    expect(screen.queryByTestId('capture-building-parts-count')).toBeNull();
    await fireEvent.press(screen.getByTestId('capture-object-0'));
    await fireEvent.press(screen.getByTestId('capture-object-visible'));
    await fireEvent.press(screen.getByTestId('capture-object-done'));
    await fireEvent.press(screen.getByTestId('capture-object-1'));
    await fireEvent.press(screen.getByTestId('capture-object-option-structure-structure.bulkhead'));
    await fireEvent.press(screen.getByTestId('capture-object-done'));
    await fireEvent.press(screen.getByRole('button', { name: 'Raise ceiling' }));
    await fireEvent.changeText(screen.getByTestId('capture-name'), 'My scan');
    expect(useCaptureStore.getState().input?.capturedObjects[0]).toMatchObject({
      visible: false,
      userCorrected: true,
    });
    expect(useCaptureStore.getState().input?.ceilingHeight).toBe(2.8);
    const canvas = jest.requireMock('../rooms/FloorPlanCanvas').FloorPlanCanvas as jest.Mock;
    expect(reviewPlan(canvas)![0].objects[0].visible).toBe(false);
    await fireEvent.press(screen.getByTestId('capture-save'));
    await waitFor(() =>
      expect(router.replace).toHaveBeenCalledWith(
        '/editor/design?newRoom=1&place=11111111-1111-4111-8111-111111111111',
      ),
    );
    expect(client.POST).toHaveBeenCalledWith('/api/v1/rooms/capture', {
      body: expect.objectContaining({ name: 'My scan', consent: true, consentVersion: 4, ceilingHeight: 2.8 }),
    });
    const body = (client.POST as jest.Mock).mock.calls[0]![1].body;
    expect(body.capturedObjects[1]).toMatchObject({ category: 'structure.bulkhead', rawCategory: 'table', userCorrected: true });
    expect(Object.keys(body).sort()).toEqual([
      'capturedObjects',
      'ceilingHeight',
      'consent',
      'consentVersion',
      'floorPolygon',
      'name',
      'openings',
    ]);
    for (const key of [
      'floors',
      'walls',
      'doors',
      'windows',
      'objects',
      'transform',
      'raw',
      'rawScan',
      'rawScanId',
      'images',
      'pointCloud',
      'mesh',
      'usdz',
      'meta',
      'openingEdited',
      'objectEdited',
      'meta.openings',
      'hints',
      'sourceId',
      'sections',
      'session',
      'confidence',
      'attributes',
      'story',
      'completedEdges',
      'curve',
      'polygonCorners',
    ])
      expect(body).not.toHaveProperty(key);
    for (const object of body.capturedObjects) {
      expect(Object.keys(object).sort()).toEqual(['category', 'rawCategory', 'width', 'depth', 'height', 'position', 'rotationY', 'visible', 'userCorrected', 'source'].sort());
      expect(object.source).toBe('ROOMPLAN');
    }
    for (const geometry of [...body.capturedObjects, ...body.openings]) {
      for (const key of [
        'transform',
        'identifier',
        'parentIdentifier',
        'dimensions',
        'raw',
        'rawScan',
        'rawScanId',
        'sourceId',
        'confidence',
        'openingEdited',
        'objectEdited',
        'meta',
        'attributes',
        'hints',
      ])
        expect(geometry).not.toHaveProperty(key);
    }
    expect(jest.requireMock('../rooms/rooms.api').refreshRooms).toHaveBeenCalled();
    expect(useCaptureStore.getState().input).toBeNull();
    expect(useCaptureStore.getState().meta).toBeNull();
    expect(useCaptureStore.getState().rawScanId).toBeNull();
  },
);
describe('M9-1f part 2: Save hands the class picks to the editor as a one-shot (memory) hand-off', () => {
  const lane = (cls: string, key: string, n: number) => ({ cls, key, count: 1, approx: false, score: 0.8, items: [{ id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`, score: 0.8, observations: 5, size: [0.4, 0.4] as [number, number] }] });
  const PLACE = '11111111-1111-4111-8111-111111111111';
  const LAMP = '22222222-2222-4222-8222-222222222222';
  const HOB = '33333333-3333-4333-8333-333333333333';
  const DESIGN = '44444444-4444-4444-8444-444444444444';
  beforeEach(() => { resetPendingPlacementsForTests(); (createDesign as jest.Mock).mockResolvedValue({ id: DESIGN }); });
  // The surface card counts products per category: it needs a query client (the other review tests have no surface rows).
  const renderReview = () => render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })}>
      <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, right: 0, bottom: 0, left: 0 } }}>
        <CaptureReview />
      </SafeAreaProvider>
    </QueryClientProvider>,
  );
  it('puts the incoming place product first, dedups, keeps it out of the URL and leaves the entry for the editor screen', async () => {
    reviewCapture({ ...sampleScanV2(), surfaceSuggestions: [lane('table_lamp', 'lighting.table_lamp', 1), lane('hob', 'appliances.hob', 2)] }, true, 'Picks', storedScan.id);
    expect(setSurfacePick('table_lamp', { productId: LAMP, name: 'Lamp' })).toBe(true);
    expect(setSurfacePick('hob', { productId: PLACE, name: 'Same as place' })).toBe(true);
    (useLocalSearchParams as jest.Mock).mockReturnValue({ place: PLACE });
    const screen = await renderReview();
    await fireEvent.press(screen.getByTestId('capture-save'));
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith(`/editor/${DESIGN}?newRoom=1`));
    const entry = pendingPlacementsFor(DESIGN);
    expect(entry?.productIds).toEqual([PLACE, LAMP]);
    expect(entry?.source).toBe('capture');
    expect(entry?.handoffId).toBeTruthy();
    expect(useCaptureStore.getState().surfacePicks).toEqual({});
  });
  it('without picks nothing is handed off and the existing ?place= path is unchanged (plus newRoom=1 from main)', async () => {
    reviewCapture({ ...sampleScanV2(), surfaceSuggestions: [lane('hob', 'appliances.hob', 2)] }, true, 'No picks', storedScan.id);
    (useLocalSearchParams as jest.Mock).mockReturnValue({ place: HOB });
    const screen = await renderReview();
    await fireEvent.press(screen.getByTestId('capture-save'));
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith(`/editor/${DESIGN}?newRoom=1&place=${HOB}`));
    expect(pendingPlacementsFor(DESIGN)).toBeNull();
  });
  it('merge with MOD-4: a place product with a configured compose draft stays in the URL; only the picks are handed off', async () => {
    reviewCapture({ ...sampleScanV2(), surfaceSuggestions: [lane('table_lamp', 'lighting.table_lamp', 1)] }, true, 'Compose', storedScan.id);
    expect(setSurfacePick('table_lamp', { productId: LAMP, name: 'Lamp' })).toBe(true);
    (useLocalSearchParams as jest.Mock).mockReturnValue({ place: PLACE, compose: 'abc' });
    const screen = await renderReview();
    await fireEvent.press(screen.getByTestId('capture-save'));
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith(`/editor/${DESIGN}?newRoom=1&place=${PLACE}&compose=abc`));
    expect(pendingPlacementsFor(DESIGN)?.productIds).toEqual([LAMP]);
  });
  // M9-1f B1 (review N5): the screen passes `detectionSent` to `surfaceHandoffItems`: keyed chips only when the room was saved with the summary.
  const keyedHandoff = async (detection: boolean) => {
    reviewCapture({ ...sampleScanV2(), surfaceSuggestions: [lane('cushion', 'textiles.cushion', 1)] }, true, 'Keyed', storedScan.id);
    expect(setSurfacePick('cushion', { productId: LAMP, name: 'Cushion' })).toBe(true);
    const state = useCaptureStore.getState();
    const sofa = state.input!.capturedObjects.find((o) => o.rawCategory === 'sofa')!;
    const row = state.meta!.surfaceSuggestions![0]!;
    // The card (no catalogue counts in this test) reports no shown rows; the test records the row it would have shown, with a position on the sofa.
    useCaptureStore.setState({ meta: { ...state.meta!, surfaceSuggestions: [{ ...row, items: [{ ...row.items[0]!, at: [sofa.position.x, sofa.position.z] }] }] } });
    (useMe as jest.Mock).mockReturnValue({
      data: { role: 'END_USER', entitlements: { captureEnabled: true }, features: detection ? ['ROOM_DETECTOR'] : [], consentRequirements: { DETECTOR: 1 },
        consents: [consent, { type: 'DETECTOR', grantedAt: '2026-11-01', withdrawnAt: null, textVersion: 1 }] },
      isPending: false, isError: false,
    });
    const screen = await renderReview();
    await act(async () => { useCaptureStore.setState({ surfaceShown: ['cushion'] }); });
    await fireEvent.press(screen.getByTestId('capture-save'));
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith(`/editor/${DESIGN}?newRoom=1`));
  };
  it('review N5: a room saved with the detection summary hands off a keyed chip (s-<cluster id>) for an item on a carrier', async () => {
    await keyedHandoff(true);
    expect((client.POST as jest.Mock).mock.calls[0]![1].body.detectionSummary.lane[0].items[0]).toMatchObject({ carrierIndex: 0 }); // the summary was sent (the store flag is reset by the discard after Save)
    expect(pendingPlacementsFor(DESIGN)?.items).toEqual([{ productId: LAMP, key: 's-00000000-0000-4000-8000-000000000001' }]);
  });
  it('review N5: without the summary (no flag) the same pick is handed off unkeyed', async () => {
    await keyedHandoff(false);
    expect((client.POST as jest.Mock).mock.calls[0]![1].body).not.toHaveProperty('detectionSummary');
    expect(pendingPlacementsFor(DESIGN)?.items).toEqual([{ productId: LAMP }]);
  });
});
it('design quota redirects to plans, retains room id and retries without a duplicate POST', async () => {
  reviewCapture(sampleScan(), true, 'Kept');
  (createDesign as jest.Mock).mockRejectedValueOnce(new ApiError(403, 'QUOTA_EXCEEDED', 'quota'));
  const screen = await renderScreen(CaptureReview);
  await fireEvent.press(screen.getByTestId('capture-save'));
  await waitFor(() => expect(router.push).toHaveBeenCalledWith('/plans?reason=quota'));
  expect(useCaptureStore.getState().roomId).toBe('room');
  expect(screen.getByTestId('capture-name').props.editable).toBe(false);
  await fireEvent.press(screen.getByTestId('capture-save'));
  await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/editor/design?newRoom=1'));
  expect(client.POST).toHaveBeenCalledTimes(1);
  expect(createDesign).toHaveBeenCalledTimes(2);
});
it('feature loss redirects to capture plans while retaining the scan', async () => {
  reviewCapture(sampleScan(), true, 'Kept');
  (client.POST as jest.Mock).mockResolvedValueOnce({
    error: { code: 'FEATURE_NOT_IN_PLAN', message: 'premium' },
    response: { ok: false, status: 403 },
  });
  const screen = await renderScreen(CaptureReview);
  await fireEvent.press(screen.getByTestId('capture-save'));
  await waitFor(() => expect(router.push).toHaveBeenCalledWith('/plans?reason=capture'));
  expect(useCaptureStore.getState().input).not.toBeNull();
  expect(useCaptureStore.getState().roomId).toBeNull();
});
it('withdrawal confirms, calls API, invalidates me and clears pending consent', async () => {
  (useMe as jest.Mock).mockReturnValue(me(true, [consent]));
  reviewCapture(sampleScan(), true, 'Kept');
  const screen = await renderScreen(Settings);
  await fireEvent.press(screen.getByRole('button', { name: /^Room scan consent/ }));
  expect(client.POST).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByRole('button', { name: 'Withdraw' }));
  await waitFor(() =>
    expect(queryClient.invalidateQueries).toHaveBeenCalledWith({ queryKey: ['me'] }),
  );
  expect(client.POST).toHaveBeenCalledWith('/api/v1/users/me/consents/capture/withdraw');
  expect(useCaptureStore.getState().consent).toBe(false);
});
it('scan again discards edits and room id', async () => {
  reviewCapture(sampleScan(), true, 'Kept');
  const screen = await renderScreen(CaptureReview);
  await fireEvent.press(screen.getByRole('button', { name: 'Scan again' }));
  expect(useCaptureStore.getState().input).toBeNull();
  expect(router.replace).toHaveBeenCalledWith('/rooms/capture');
});
it('ceiling stepper stops at shared bounds and concurrent saves issue one POST', async () => {
  reviewCapture(sampleScan(), true, 'Kept');
  useCaptureStore.setState({ input: { ...useCaptureStore.getState().input!, ceilingHeight: 6 } });
  const screen = await renderScreen(CaptureReview);
  expect(
    screen.getByRole('button', { name: 'Raise ceiling' }).props.accessibilityState.disabled,
  ).toBe(true);
  await act(() =>
    useCaptureStore.setState({ input: { ...useCaptureStore.getState().input!, ceilingHeight: 2 } }),
  );
  expect(
    screen.getByRole('button', { name: 'Lower ceiling' }).props.accessibilityState.disabled,
  ).toBe(true);
  await act(async () => {
    await Promise.all([saveCapture(), saveCapture()]);
  });
  expect(client.POST).toHaveBeenCalledTimes(1);
});
it('API body contains only normalized geometry and me is refreshed by withdrawal', async () => {
  const input = normalizeCapture(sampleScan()).input;
  await createCaptureRoom({ ...input, name: 'Normalized', consent: true, consentVersion: CAPTURE_CONSENT_TEXT_VERSION });
  const body = (client.POST as jest.Mock).mock.calls[0]![1].body;
  expect(body).not.toHaveProperty('floors');
  expect(body).not.toHaveProperty('transform');
  expect(body.capturedObjects[0]).not.toHaveProperty('id');
  await withdrawCaptureConsent();
  expect(queryClient.invalidateQueries).toHaveBeenCalledWith({ queryKey: ['me'] });
});

it.each(['loading', 'failed'])(
  'hides the class-A scan card when entitlements are %s',
  async (state) => {
    (useMe as jest.Mock).mockReturnValue({
      ...me(false),
      data: undefined,
      isPending: state === 'loading',
      isError: state === 'failed',
    });
    const screen = await renderScreen(NewRoom);
    expect(screen.queryByTestId('rooms-new-capture')).toBeNull();
    expect(screen.queryByText('Available on Premium')).toBeNull();
    expect(router.push).not.toHaveBeenCalled();
  },
);
it('refreshes stale consent and replaces review; acceptance makes the next save succeed', async () => {
  (useMe as jest.Mock).mockReturnValue(me(true, [consent]));
  reviewCapture(sampleScan(), false, 'Kept scan');
  (client.POST as jest.Mock).mockResolvedValueOnce({
    error: { code: 'CAPTURE_CONSENT_REQUIRED', message: 'Consent required' },
    response: { ok: false, status: 400 },
  });
  (queryClient.invalidateQueries as jest.Mock).mockImplementationOnce(async () => {
    (useMe as jest.Mock).mockReturnValue(me(true, [{ ...consent, withdrawnAt: 'now' }]));
  });
  const review = await renderScreen(CaptureReview);
  await fireEvent.press(review.getByTestId('capture-save'));
  await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/rooms/capture'));
  expect(router.push).not.toHaveBeenCalled();
  expect(queryClient.invalidateQueries).toHaveBeenCalledWith({
    queryKey: ['me'],
    refetchType: 'all',
  });
  await review.unmount();
  const capture = await renderScreen(Capture);
  expect(capture.getByTestId('capture-consent')).toBeTruthy();
  expect(capture.getByTestId('capture-start').props.accessibilityState.disabled).toBe(true);
  await fireEvent.press(capture.getByTestId('capture-consent'));
  await fireEvent.press(capture.getByTestId('capture-start'));
  expect(useCaptureStore.getState().consent).toBe(true);
  await capture.unmount();
  const retry = await renderScreen(CaptureReview);
  await fireEvent.press(retry.getByTestId('capture-save'));
  await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/editor/design?newRoom=1'));
  expect((client.POST as jest.Mock).mock.calls[1]![1].body.consent).toBe(true);
});
it.each(['NO_FLOOR', 'TOO_COMPLEX', 'INVALID_POLYGON'] as const)(
  'shows the translated %s normalizer error on the capture screen',
  async (code) => {
    const native = jest
      .spyOn(captureNative, 'startCapture')
      .mockRejectedValueOnce(new CaptureNormalizationError(code));
    const show = jest.spyOn(toast, 'show').mockImplementation(() => {});
    const screen = await renderScreen(Capture);
    await fireEvent.press(screen.getByTestId('capture-consent'));
    await fireEvent.press(screen.getByTestId('capture-start'));
    await waitFor(() => expect(screen.getByTestId('capture-error').props.children).toBe(i18n.t(`capture.errors.${code}`)));
    expect(show).not.toHaveBeenCalled();
    native.mockRestore();
    show.mockRestore();
  },
);
it('renders translated warning codes with their parameters in the review', async () => {
  const raw = sampleScan();
  raw.floors.push(raw.floors[0]!);
  reviewCapture(raw, true, 'Warned scan');
  const screen = await renderScreen(CaptureReview);
  expect(screen.getByText('2 floors were found. The largest floor was used.')).toBeTruthy();
});

it.each(['en', 'tr'])('renders all eight accessible pre-scan tips in %s with scalable, wrapping text', async (language) => {
  await act(async () => { await i18n.changeLanguage(language); });
  try {
    const screen = await renderScreen(Capture);
    expect(screen.getByTestId('capture-tips')).toBeTruthy();
    expect(screen.getByRole('header', { name: i18n.t('capture.tips.title') })).toBeTruthy();
    for (const tip of ['curtains', 'doors', 'walk', 'steps', 'zones', 'light', 'corners', 'mirrors']) {
      const text = i18n.t(`capture.tips.${tip}`);
      expect(screen.getByLabelText(text).props.accessible).toBe(true);
      const rowText = screen.getByText(text);
      expect(rowText.props.maxFontSizeMultiplier).toBe(MAX_FONT_SCALE);
      expect(rowText.props.style).toMatchObject({ flexShrink: 1 });
      expect(rowText.props.style.height).toBeUndefined();
      const icon = screen.getByTestId(`capture-tip-icon-${tip}`, { includeHiddenElements: true });
      expect(icon.props.accessibilityElementsHidden).toBe(true);
      expect(icon.props.importantForAccessibility).toBe('no-hide-descendants');
      expect(icon.props['aria-hidden']).toBe(true);
    }
    expect(screen.getByTestId('capture-start')).toBeTruthy();
  } finally {
    await act(async () => { await i18n.changeLanguage('en'); });
  }
});

it.each(['en', 'tr'])('renders translated hints and object names in %s, keeps hints through edits, and permits save', async (language) => {
  await act(async () => { await i18n.changeLanguage(language); });
  try {
    const raw = guidanceScan();
    reviewCapture(raw, true, 'Guidance scan');
    const hints = useCaptureStore.getState().hints;
    expect(hints).toEqual(scanHints(raw, normalizeCapture(raw)));
    const screen = await renderScreen(CaptureReview);
    expect(screen.getByRole('header', { name: i18n.t('capture.hints.title') })).toBeTruthy();
    const openPlan = language === 'tr'
      ? 'Burası açık planlı görünüyor (salon, mutfak). Daha doğru sonuç için bölge bölge tara.'
      : 'This looks like an open-plan space (living room, kitchen). For a more accurate result, scan one zone at a time.';
    expect(screen.getByText(openPlan)).toBeTruthy();
    for (const hint of hints) {
      const params = hint.code === 'OPEN_PLAN'
        ? { labels: hint.params.labels.map((label) => i18n.t(`capture.sections.${label}`)).join(', ') }
        : hint.params;
      const text = i18n.t(`capture.hints.${hint.code}`, params);
      expect(screen.getByText(text).props.maxFontSizeMultiplier).toBe(MAX_FONT_SCALE);
      expect(screen.getByLabelText(text).props.accessible).toBe(true);
      const icon = screen.getByTestId(`capture-hint-icon-${hint.code}`, { includeHiddenElements: true });
      expect(icon.props.accessibilityElementsHidden).toBe(true);
      expect(icon.props.importantForAccessibility).toBe('no-hide-descendants');
      expect(icon.props['aria-hidden']).toBe(true);
    }
    expect(screen.getByTestId('capture-object-0').props.accessibilityLabel).toMatch(language === 'tr' ? /^Dolap/ : /^Cabinet/);
    await fireEvent.press(screen.getByTestId('capture-object-0'));
    await fireEvent.press(screen.getByTestId('capture-object-visible'));
    await fireEvent.press(screen.getByTestId('capture-object-done'));
    await fireEvent.press(screen.getByRole('button', { name: i18n.t('capture.lowerCeiling') }));
    expect(useCaptureStore.getState().hints).toBe(hints);
    expect(screen.getByTestId('capture-hints')).toBeTruthy();
    expect(screen.getByTestId('capture-save').props.accessibilityState.disabled).toBe(false);
    await fireEvent.press(screen.getByTestId('capture-save'));
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/editor/design?newRoom=1'));
    const body = (client.POST as jest.Mock).mock.calls[0]![1].body;
    expect(body).not.toHaveProperty('hints');
    expect(body.capturedObjects.every((object: object) => !('hints' in object))).toBe(true);
    expect(useCaptureStore.getState().hints).toEqual([]);
  } finally {
    await act(async () => { await i18n.changeLanguage('en'); });
  }
});

it('renders the area-only OPEN_PLAN copy without empty parentheses', async () => {
  const raw = sampleScanV2();
  raw.sections = [];
  raw.floors[0]!.polygonCorners[1]!.x = raw.floors[0]!.polygonCorners[2]!.x = hintThresholds.openPlanMinArea / 4;
  reviewCapture(raw, true, 'Large scan');
  const screen = await renderScreen(CaptureReview);
  expect(screen.getByText(i18n.t('capture.hints.OPEN_PLAN_AREA'))).toBeTruthy();
});

it('localizes attribute-specific object names and preserves unknown raw categories', async () => {
  const raw = sampleScanV2();
  raw.objects[0]!.attributes = { sofaType: 'lShapedExtension' };
  raw.objects[1]!.category = 'future furniture';
  reviewCapture(raw, true, 'Names');
  const screen = await renderScreen(CaptureReview);
  expect(screen.getByTestId('capture-object-0').props.accessibilityLabel).toMatch(/^Corner sofa/);
  expect(screen.getByTestId('capture-object-1').props.accessibilityLabel).toMatch(/^future furniture/);
  expect(screen.queryByTestId('capture-hints')).toBeNull();
});

it('keeps hints on Continue review, then clears them on discard and v1 review', async () => {
  const raw = guidanceScan();
  reviewCapture(raw, true, 'Retained');
  const hints = useCaptureStore.getState().hints;
  expect(hints.length).toBeGreaterThan(0);
  const native = jest.spyOn(captureNative, 'startCapture');
  try {
    const screen = await renderScreen(Capture);
    await fireEvent.press(screen.getByTestId('capture-consent'));
    await fireEvent.press(screen.getByTestId('capture-start'));
    expect(router.replace).toHaveBeenCalledWith('/rooms/capture-review');
    expect(native).not.toHaveBeenCalled();
    expect(useCaptureStore.getState().hints).toBe(hints);
    await act(() => discardCapture());
    expect(useCaptureStore.getState().hints).toEqual([]);
    await act(() => {
      reviewCapture(raw, true, 'Again');
      reviewCapture(sampleScan(), true, 'Legacy');
    });
    expect(useCaptureStore.getState().hints).toEqual([]);
  } finally {
    native.mockRestore();
  }
});


it.each(['active', 'inactive', 'background'] as const)('retains interruption inline while %s and clears on Start', async (state) => {
  AppState.currentState = state;
  let change!: (state: AppStateStatus) => void;
  const subscription = jest.spyOn(AppState, 'addEventListener').mockImplementation((_event, callback) => {
    change = callback;
    return { remove: jest.fn() };
  });
  const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibilityWithOptions').mockImplementation(() => {});
  const native = jest.spyOn(captureNative, 'startCapture').mockRejectedValueOnce({ code: 'INTERRUPTED' });
  const show = jest.spyOn(toast, 'show').mockImplementation(() => {});
  try {
    const screen = await renderScreen(Capture);
    await fireEvent.press(screen.getByTestId('capture-consent'));
    await fireEvent.press(screen.getByTestId('capture-start'));
    const text = i18n.t('capture.errors.INTERRUPTED');
    await waitFor(() => expect(screen.getByTestId('capture-error').props.children).toBe(text));
    expect(screen.getByTestId('capture-error').props.accessibilityRole).toBe('alert');
    expect(show).not.toHaveBeenCalled();
    expect(announce).toHaveBeenCalledTimes(state === 'active' ? 1 : 0);
    AppState.currentState = 'active';
    await act(() => change('active'));
    expect(announce).toHaveBeenCalledTimes(1);
    expect(announce).toHaveBeenCalledWith(text, { queue: true });
    await act(() => { change('background'); change('active'); });
    expect(announce).toHaveBeenCalledTimes(1);
    expect(screen.getByText(text)).toBeTruthy();
    native.mockRejectedValueOnce({ code: 'CANCELLED' });
    await fireEvent.press(screen.getByTestId('capture-start'));
    await waitFor(() => expect(screen.getByTestId('capture-error').props.children).toBe(''));
    await act(() => { change('background'); change('active'); });
    expect(announce).toHaveBeenCalledTimes(1);
  } finally {
    subscription.mockRestore(); announce.mockRestore(); native.mockRestore(); show.mockRestore();
  }
});

it('stores summary as soon as the room exists, even when design creation fails; retry is idempotent', async () => {
  await AsyncStorage.clear();
  reviewCapture(guidanceScan(), true, 'Saved');
  const { input, meta } = useCaptureStore.getState();
  expect(meta?.objects.some((object) => object.attributes)).toBe(true);
  const expectedObjects = input!.capturedObjects.map((object, index) => ({
    category: object.category,
    ...(meta?.objects[index]?.attributes ? { attributes: meta.objects[index]!.attributes } : {}),
  }));
  (createDesign as jest.Mock).mockRejectedValueOnce(new Error('quota'));
  await expect(saveCapture()).rejects.toThrow('quota');
  const entries = await readCaptureSummaries('customer');
  expect(entries).toHaveLength(1);
  expect(entries[0]).toMatchObject({ roomId: 'room', hints: useCaptureStore.getState().hints });
  expect(entries[0]?.objects).toEqual(expectedObjects);
  const json = (await AsyncStorage.getItem(captureSummaryKey('customer')))!;
  expect(JSON.parse(json)[0].objects).toEqual(expectedObjects);
  expect(json).not.toMatch(/sourceId|identifier/);
  await saveCapture();
  expect(await readCaptureSummaries('customer')).toEqual(entries);
  expect(client.POST).toHaveBeenCalledTimes(1);
});

it('omits scanned attributes from retyped summaries but keeps them for a hidden item with its scanned type', async () => {
  await AsyncStorage.clear();
  const raw = sampleScanV2();
  raw.objects[0]!.category = 'storage';
  raw.objects[0]!.attributes = { storageType: 'shelf' };
  reviewCapture(raw, true, 'Retyped summary');
  expect(applyObjectCorrection(0, { category: 'storage', visible: true })).toBe('changed');
  setObjectVisible(1, false);
  await saveCapture();
  const entries = await readCaptureSummaries('customer');
  expect(entries[0]!.objects[0]).toEqual({ category: 'storage' });
  expect(entries[0]!.objects[1]).toEqual({ category: 'tables.coffee', attributes: { tableType: 'coffee', tableShapeType: 'rectangular' } });
  const body = (client.POST as jest.Mock).mock.calls[0]![1].body;
  expect(body.capturedObjects[0]).toMatchObject({ category: 'storage', rawCategory: 'storage', userCorrected: true });
  expect(body.capturedObjects[1]).toMatchObject({ visible: false, userCorrected: true });
  expect(body).not.toHaveProperty('objectEdited');
});

it('P3-2g-h A3: a bulkhead kept hidden stays in the summary, so the other objects keep their attributes', async () => {
  await AsyncStorage.clear();
  const raw = sampleScanV2();
  const ceiling = raw.walls[0]!.dimensions.y;
  raw.objects[0] = { ...raw.objects[0]!, category: 'storage', attributes: undefined,
    dimensions: { x: 2, y: 0.3, z: 0.5 }, transform: captureTransform(2.5, ceiling - 0.15, 3.7) };
  reviewCapture(raw, true, 'Bulkhead summary');
  expect(useCaptureStore.getState().meta!.objects[0]!.classification).toMatchObject({ ruleId: 'S2' });
  await saveCapture();
  const body = (client.POST as jest.Mock).mock.calls[0]![1].body;
  expect(body.ceilingAreas).toHaveLength(1);
  expect(body.capturedObjects[0]).toMatchObject({ category: 'structure.bulkhead', visible: false });
  const entry = (await readCaptureSummaries('customer'))[0]!;
  const saved = body.capturedObjects.map((object: object, i: number) => ({ ...object, id: `o-${i}` }));
  expect(entry.objects.map((object) => object.category)).toEqual(saved.map((object: { category: string }) => object.category));
  expect(summaryStorage.summaryObjectAttributes(entry, saved, 1)).toEqual({ tableType: 'coffee', tableShapeType: 'rectangular' });
});

it('keeps attributes for context-classified and confirmed summaries while POST stays on the allow-list', async () => {
  await AsyncStorage.clear();
  const raw = sampleScanV2();
  raw.objects[0] = { ...raw.objects[0]!, category: 'storage', attributes: { storageType: 'shelf' },
    dimensions: { x: 1, y: 0.2, z: 0.4 }, transform: captureTransform(3, 0.8, 0.2) };
  raw.objects[1] = { ...raw.objects[1]!, category: 'stairs', attributes: { tableType: 'coffee' },
    dimensions: { x: 1, y: 0.3, z: 1 }, transform: captureTransform(2, 0.15, 2) };
  reviewCapture(raw, true, 'Classified summary');
  expect(useCaptureStore.getState().input!.capturedObjects[0]!.category).toBe('storage.wall_shelf');
  expect(useCaptureStore.getState().meta!.objects[1]!.classification).toMatchObject({ key: 'structure.step', confidence: 'low' });
  applyObjectCorrection(1, { category: 'structure.step', visible: false, confirm: true });
  await saveCapture();
  const entries = await readCaptureSummaries('customer');
  expect(entries[0]!.objects).toEqual([
    { category: 'storage.wall_shelf', attributes: { storageType: 'shelf' } },
    { category: 'structure.step', attributes: { tableType: 'coffee' } },
  ]);
  const body = (client.POST as jest.Mock).mock.calls[0]![1].body;
  expect(JSON.stringify(body)).not.toMatch(/classification|ruleId|attributes|confidence|sourceId|meta/);
  for (const object of body.capturedObjects) expect(Object.keys(object).sort()).toEqual(
    ['category', 'rawCategory', 'width', 'depth', 'height', 'position', 'rotationY', 'visible', 'userCorrected', 'source'].sort());
  expect(body.capturedObjects[1]).toMatchObject({ category: 'structure.step', visible: false, userCorrected: true });
});

it('sends only the object allow-list plus a retained allowed anchor after corrections', async () => {
  reviewCapture(sampleScanV2(), true, 'Anchors');
  const before = useCaptureStore.getState();
  useCaptureStore.setState({ input: { ...before.input!, capturedObjects: before.input!.capturedObjects.map((object, index) =>
    ({ ...object, anchor: index === 0 ? 'WALL' : 'FLOOR' })) } });
  applyObjectCorrection(0, { category: 'office.chair', visible: true });
  applyObjectCorrection(1, { category: 'tables.dining', visible: false });
  await saveCapture();
  const body = (client.POST as jest.Mock).mock.calls[0]![1].body;
  const keys = ['category', 'rawCategory', 'width', 'depth', 'height', 'position', 'rotationY', 'visible', 'userCorrected', 'source'];
  expect(Object.keys(body.capturedObjects[0]).sort()).toEqual(keys.sort());
  expect(Object.keys(body.capturedObjects[1]).sort()).toEqual([...keys, 'anchor'].sort());
  expect(body.capturedObjects[1]).toMatchObject({ anchor: 'FLOOR', category: 'tables.dining', visible: false, userCorrected: true });
  expect(body).not.toHaveProperty('objectEdited');
  expect(JSON.stringify(body)).not.toMatch(/objectEdited|openingEdited|confidence|sourceId|attributes|meta|classification|ruleId|typeConfirmed/);
});

it('object and opening sheets clear each other, gate Save, and highlight saved visibility until Done', async () => {
  reviewCapture(guidanceScan(), true, 'Selections');
  const hints = useCaptureStore.getState().hints;
  const screen = await renderScreen(CaptureReview);
  const canvas = jest.requireMock('../rooms/FloorPlanCanvas').FloorPlanCanvas as jest.Mock;
  expect(screen.getByText(i18n.t('capture.hints.original'))).toBeTruthy();
  await fireEvent.press(screen.getByTestId('capture-object-0'));
  expect(reviewPlan(canvas)![0].highlightObjectId).toBe('object-0');
  expect(screen.getByTestId('capture-save').props.accessibilityState.disabled).toBe(true);
  await fireEvent.press(screen.getByTestId('capture-object-visible'));
  expect(reviewPlan(canvas)![0].objects[0].visible).toBe(true);
  await fireEvent.press(screen.getByTestId('capture-opening-0'));
  expect(screen.queryByTestId('capture-object-modal')).toBeNull();
  expect(reviewPlan(canvas)![0].highlightObjectId).toBeUndefined();
  expect(reviewPlan(canvas)![0].highlightOpeningId).toBe('opening-0');
  await fireEvent.press(screen.getByTestId('capture-object-0'));
  expect(screen.queryByTestId('capture-opening-modal')).toBeNull();
  expect(reviewPlan(canvas)![0].highlightOpeningId).toBeUndefined();
  await fireEvent.press(screen.getByTestId('capture-object-option-structure-structure.bulkhead'));
  await fireEvent.press(screen.getByTestId('capture-object-visible'));
  await fireEvent.press(screen.getByTestId('capture-object-done'));
  expect(screen.getByTestId('capture-save').props.accessibilityState.disabled).toBe(false);
  expect(useCaptureStore.getState().hints).toBe(hints);
  await fireEvent.press(screen.getByTestId('capture-object-0'));
  expect(reviewPlan(canvas)![0].highlightObjectId).toBe('object-0');
  expect(reviewPlan(canvas)![0].objects[0].visible).toBe(false);
  expect(screen.getByTestId('capture-object-visible').props.accessibilityState.checked).toBe(false);
  await fireEvent.press(screen.getByTestId('capture-object-cancel'));
  expect(reviewPlan(canvas)![0].highlightObjectId).toBeUndefined();
});

it.each(['disk write', 'upsert rejection'] as const)('storage %s failure never fails save or leaks an unhandled rejection', async (failure) => {
  await AsyncStorage.clear();
  const unhandled = jest.fn();
  process.on('unhandledRejection', unhandled);
  const storage = failure === 'disk write'
    ? jest.spyOn(AsyncStorage, 'setItem').mockRejectedValueOnce(new Error('disk full'))
    : jest.spyOn(summaryStorage, 'upsertCaptureSummary').mockRejectedValueOnce(new Error('storage unavailable'));
  try {
    reviewCapture(sampleScanV2(), true, 'Saved');
    await expect(saveCapture()).resolves.toBe('design');
    // Let the event loop surface any unhandled rejection before reading through the storage queue.
    await new Promise((resolve) => setTimeout(resolve, 0));
    await readCaptureSummaries('customer');
    expect(storage).toHaveBeenCalled();
    expect(unhandled).not.toHaveBeenCalled();
  } finally {
    process.removeListener('unhandledRejection', unhandled);
    storage.mockRestore();
  }
});

it('does not store a late save after capture input is discarded', async () => {
  await AsyncStorage.clear();
  reviewCapture(sampleScanV2(), true, 'Discarded');
  let complete!: (value: unknown) => void;
  (client.POST as jest.Mock).mockReturnValueOnce(new Promise((resolve) => { complete = resolve; }));
  const pending = saveCapture();
  discardCapture();
  complete({ data: { id: 'orphan' }, response: { ok: true, status: 201 } });
  await expect(pending).resolves.toBeNull();
  expect(await AsyncStorage.getItem(captureSummaryKey('customer'))).toBeNull();
});


it('clears a pending announcement when Start is tapped before returning to active', async () => {
  AppState.currentState = 'background';
  let change!: (state: AppStateStatus) => void;
  const subscription = jest.spyOn(AppState, 'addEventListener').mockImplementation((_event, callback) => {
    change = callback;
    return { remove: jest.fn() };
  });
  const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibilityWithOptions').mockImplementation(() => {});
  const native = jest.spyOn(captureNative, 'startCapture')
    .mockRejectedValueOnce({ code: 'INTERRUPTED' }).mockRejectedValueOnce({ code: 'CANCELLED' });
  const show = jest.spyOn(toast, 'show').mockImplementation(() => {});
  try {
    const screen = await renderScreen(Capture);
    await fireEvent.press(screen.getByTestId('capture-consent'));
    await fireEvent.press(screen.getByTestId('capture-start'));
    await waitFor(() => expect(screen.getByTestId('capture-error').props.children).toBe(i18n.t('capture.errors.INTERRUPTED')));
    await fireEvent.press(screen.getByTestId('capture-start'));
    await waitFor(() => expect(screen.getByTestId('capture-error').props.children).toBe(''));
    AppState.currentState = 'active';
    await act(() => change('active'));
    expect(announce).not.toHaveBeenCalled();
    expect(show).not.toHaveBeenCalled();
  } finally {
    subscription.mockRestore(); announce.mockRestore(); native.mockRestore(); show.mockRestore();
  }
});

it('selects a DEBUG probe and passes it to capture', async () => {
  jest.spyOn(AppState, 'addEventListener').mockReturnValue({ remove: jest.fn() });
  (useMe as jest.Mock).mockReturnValue(me(true, [consent]));
  const native = jest.spyOn(captureNative, 'startCapture').mockRejectedValueOnce({ code: 'CANCELLED' });
  const screen = await renderScreen(Capture);
  expect(screen.getByTestId('capture-probe-off').props.accessibilityState.checked).toBe(true);
  await fireEvent.press(screen.getByTestId('capture-probe-customSessionRerun'));
  expect(screen.getByTestId('capture-probe-customSessionRerun').props.accessibilityState.checked).toBe(true);
  await fireEvent.press(screen.getByTestId('capture-probe-level2'));
  expect(screen.getByTestId('capture-probe-level2').props.accessibilityState.checked).toBe(true);
  await fireEvent.press(screen.getByTestId('capture-start'));
  await waitFor(() => expect(native).toHaveBeenCalledWith({ probe: 'level2' }));
});
it('hides the probe selector in production', async () => {
  jest.spyOn(AppState, 'addEventListener').mockReturnValue({ remove: jest.fn() });
  const original = __DEV__;
  Object.defineProperty(globalThis, '__DEV__', { value: false, configurable: true, writable: true });
  try {
    const screen = await renderScreen(Capture);
    expect(screen.queryByTestId('capture-probe')).toBeNull();
    expect(screen.queryByTestId('capture-detector')).toBeNull();
  } finally {
    Object.defineProperty(globalThis, '__DEV__', { value: original, configurable: true, writable: true });
  }
});

it('edits a draft only on Done, preserves Cancel, exposes modal/header/labels and highlights selection', async () => {
  reviewCapture(sampleScanV2(), true, 'Corrections');
  const screen = await renderScreen(CaptureReview);
  const original = useCaptureStore.getState().input!.openings[0]!;
  const row = screen.getByTestId('capture-opening-0');
  expect(row.props.accessibilityRole).toBe('button');
  const visible = i18n.t('capture.openings.row', { kind: i18n.t(`capture.openings.kinds.${effectiveOpeningKind(original)}`), wall: original.wallIndex + 1,
    width: original.width.toLocaleString(i18n.language, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) });
  expect(row.props.accessibilityLabel.startsWith(visible)).toBe(true);
  expect(screen.getByText(visible)).toBeTruthy();
  await fireEvent.press(row);
  expect(screen.getByTestId('capture-opening-modal').props.accessibilityViewIsModal).toBe(true);
  expect(screen.getByRole('header', { name: i18n.t('capture.openings.editTitle') })).toBeTruthy();
  const canvas = jest.requireMock('../rooms/FloorPlanCanvas').FloorPlanCanvas as jest.Mock;
  expect(reviewPlan(canvas)![0].highlightOpeningId).toBe('opening-0');
  await fireEvent.changeText(screen.getByTestId('capture-opening-width'), '1,1');
  expect(useCaptureStore.getState().input!.openings[0]).toEqual(original);
  await fireEvent.press(screen.getByTestId('capture-opening-cancel'));
  expect(useCaptureStore.getState().input!.openings[0]).toEqual(original);
  expect(reviewPlan(canvas)![0].highlightOpeningId).toBeUndefined();
  await fireEvent.press(screen.getByTestId('capture-opening-0'));
  await fireEvent.changeText(screen.getByTestId('capture-opening-width'), '1.1');
  await fireEvent.press(screen.getByTestId('capture-opening-done'));
  expect(useCaptureStore.getState().openingEdited[0]).toBe(true);
  expect(screen.getByText(i18n.t('capture.openings.edited'))).toBeTruthy();
  await fireEvent.press(screen.getByTestId('capture-save'));
  await waitFor(() => expect(client.POST).toHaveBeenCalled());
  const body = (client.POST as jest.Mock).mock.calls[0]![1].body;
  expect(body.openings[0].width).toBe(1.1);
  expect(body).not.toHaveProperty('openingEdited');
  expect(body).not.toHaveProperty('meta');
  body.openings.forEach((opening: object) => expect(opening).not.toHaveProperty('confidence'));
});
it('P3-2f2: "Openings to check" lists flagged openings; confirming the type marks it checked and the POST sends the kind', async () => {
  const raw = sampleScanV2();
  raw.doors[0]!.confidence = 'low';
  reviewCapture(raw, true, 'Check');
  const index = useCaptureStore.getState().input!.openings.findIndex((opening) => opening.type === 'DOOR');
  const screen = await renderScreen(CaptureReview);
  expect(screen.getByText(i18n.t('capture.openings.checkTitle', { count: 1 }))).toBeTruthy();
  const check = screen.getByTestId(`capture-opening-check-${index}`);
  expect(check.props.accessibilityLabel).toContain(i18n.t('capture.openings.lowConfidence'));
  await fireEvent.press(check);
  const canvas = jest.requireMock('../rooms/FloorPlanCanvas').FloorPlanCanvas as jest.Mock;
  expect(reviewPlan(canvas)![0].highlightOpeningId).toBe(`opening-${index}`);
  await fireEvent.press(screen.getByTestId('capture-opening-done'));
  expect(useCaptureStore.getState().input!.openings[index]!.kind).toBe('DOOR');
  // Confirming the shown kind checks it without counting as an edit.
  expect(useCaptureStore.getState().openingEdited[index]).toBe(false);
  expect(screen.queryByTestId('capture-openings-check')).toBeNull();
  expect(screen.getByTestId(`capture-opening-${index}`).props.accessibilityLabel).toMatch(/ · Checked$/);
  // A real kind change is an edit.
  await fireEvent.press(screen.getByTestId(`capture-opening-${index}`));
  await fireEvent.press(screen.getByTestId('capture-opening-kind'));
  await fireEvent.press(screen.getByRole('radio', { name: i18n.t('capture.openings.kinds.SLIDING_DOOR') }));
  await fireEvent.press(screen.getByTestId('capture-opening-done'));
  expect(useCaptureStore.getState().openingEdited[index]).toBe(true);
  await fireEvent.press(screen.getByTestId('capture-save'));
  await waitFor(() => expect(client.POST).toHaveBeenCalled());
  const body = (client.POST as jest.Mock).mock.calls[0]![1].body;
  expect(body.openings[index]).toMatchObject({ type: 'DOOR', kind: 'SLIDING_DOOR', swing: 'NONE', captureConfidence: 'low' });
  body.openings.forEach((opening: { kind?: string }, i: number) => { if (i !== index) expect(opening).not.toHaveProperty('kind'); });
});
it('Hide closes the sheet, clears the highlight and removes the opening from the POST', async () => {
  reviewCapture(sampleScanV2(), true, 'Hide');
  const original = useCaptureStore.getState().input!.openings;
  const screen = await renderScreen(CaptureReview);
  await fireEvent.press(screen.getByTestId('capture-opening-0'));
  await fireEvent.press(screen.getByTestId('capture-opening-hide'));
  expect(screen.queryByTestId('capture-opening-modal')).toBeNull();
  expect(useCaptureStore.getState().input!.openings).toEqual(original.slice(1));
  const canvas = jest.requireMock('../rooms/FloorPlanCanvas').FloorPlanCanvas as jest.Mock;
  expect(reviewPlan(canvas)![0].highlightOpeningId).toBeUndefined();
  await fireEvent.press(screen.getByTestId('capture-save'));
  await waitFor(() => expect(client.POST).toHaveBeenCalled());
  expect((client.POST as jest.Mock).mock.calls[0]![1].body.openings).toEqual(original.slice(1));
});
it('targets the current widest window from the hint and removes the action after correction', async () => {
  const raw = guidanceScan();
  reviewCapture(raw, true, 'Split');
  const screen = await renderScreen(CaptureReview);
  const index = useCaptureStore.getState().input!.openings.findIndex((opening) => opening.type === 'WINDOW');
  await fireEvent.press(screen.getByTestId('capture-opening-split-hint'));
  const canvas = jest.requireMock('../rooms/FloorPlanCanvas').FloorPlanCanvas as jest.Mock;
  expect(reviewPlan(canvas)![0].highlightOpeningId).toBe(`opening-${index}`);
  await fireEvent.press(screen.getByTestId('capture-opening-split'));
  await fireEvent.changeText(screen.getByTestId('capture-split-width'), '1.5');
  await fireEvent.press(screen.getByTestId('capture-opening-done'));
  const openings = useCaptureStore.getState().input!.openings;
  expect(openings[index]!.type).toBe('WINDOW');
  expect(openings[index + 1]!.type).toBe('DOOR');
  // P3-2f2: both parts count as checked.
  expect([openings[index]!.kind, openings[index + 1]!.kind]).toEqual(['WINDOW', 'DOOR']);
  expect(screen.queryByTestId(`capture-opening-check-${index}`)).toBeNull();
  expect(screen.queryByTestId('capture-opening-split-hint')).toBeNull();
  expect(useCaptureStore.getState().meta!.openings).toHaveLength(openings.length);
  await fireEvent.press(screen.getByTestId('capture-save'));
  await waitFor(() => expect(client.POST).toHaveBeenCalled());
  expect((client.POST as jest.Mock).mock.calls[0]![1].body.openings).toEqual(openings);
});
it('blocks invalid drafts with a specific announced error and blocks invalid stored geometry/name', async () => {
  reviewCapture(sampleScanV2(), true, 'Invalid');
  const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => {});
  const screen = await renderScreen(CaptureReview);
  await fireEvent.press(screen.getByTestId('capture-opening-0'));
  await fireEvent.changeText(screen.getByTestId('capture-opening-width'), 'bad');
  expect(screen.getByTestId('capture-opening-done').props.accessibilityState.disabled).toBe(true);
  expect(screen.getByTestId('capture-opening-error').props.children).toContain(i18n.t('capture.openings.reasons.RANGE'));
  expect(announce).toHaveBeenCalledWith(expect.stringContaining(i18n.t('capture.openings.reasons.RANGE')));
  await fireEvent.changeText(screen.getByTestId('capture-opening-width'), '1.2');
  expect(screen.getByTestId('capture-opening-done').props.accessibilityState.disabled).toBe(false);
  await fireEvent.press(screen.getByTestId('capture-opening-cancel'));
  await act(() => updateOpening(0, { width: 10 }));
  expect(screen.getByTestId('capture-save').props.accessibilityState.disabled).toBe(true);
  expect(screen.getByTestId('capture-openings-summary')).toBeTruthy();
  expect(await saveCapture()).toBeNull();
  expect(client.POST).not.toHaveBeenCalled();
  await act(() => updateOpening(0, { width: 1 }));
  await fireEvent.changeText(screen.getByTestId('capture-name'), ' ');
  expect(screen.getByTestId('capture-save').props.accessibilityState.disabled).toBe(true);
  announce.mockRestore();
});
it('height warnings never block saving, an overlap does (P3-2f0); ceiling changes refresh height warnings', async () => {
  reviewCapture(sampleScanV2(), true, 'Warnings');
  const state = useCaptureStore.getState();
  useCaptureStore.setState({ input: { ...state.input!, openings: [{ ...state.input!.openings[0]!, type: 'WINDOW', height: 2.7, sillHeight: 0 }] },
    meta: { ...state.meta!, openings: [{}] }, openingEdited: [false] });
  const screen = await renderScreen(CaptureReview);
  expect(screen.queryByText(i18n.t('capture.openings.reasons.HEIGHT'))).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: i18n.t('capture.lowerCeiling') }));
  expect(screen.getByText(i18n.t('capture.openings.reasons.HEIGHT'))).toBeTruthy();
  expect(screen.getByTestId('capture-save').props.accessibilityState.disabled).toBe(false);
  await act(() => {
    const current = useCaptureStore.getState();
    useCaptureStore.setState({ input: { ...current.input!, openings: [...current.input!.openings, { ...current.input!.openings[0]! }] } });
  });
  expect(screen.getAllByText(i18n.t('capture.openings.reasons.OVERLAP'))).toHaveLength(2);
  expect(screen.getByTestId('capture-openings-summary').props.children).toContain(i18n.t('capture.openings.reasons.OVERLAP'));
  expect(screen.getByTestId('capture-save').props.accessibilityState.disabled).toBe(true);
  expect(await saveCapture()).toBeNull();
  expect(client.POST).not.toHaveBeenCalled();
});
it('the opening editor shows an overlap with another opening and disables "Bitti" (P3-2f0)', async () => {
  reviewCapture(sampleScanV2(), true, 'Overlap');
  const openings = useCaptureStore.getState().input!.openings;
  const index = openings.findIndex((opening) => opening.type === 'DOOR');
  const other = openings.findIndex((opening, i) => i !== index && opening.wallIndex !== openings[index]!.wallIndex);
  const screen = await renderScreen(CaptureReview);
  await fireEvent.press(screen.getByTestId(`capture-opening-${other}`));
  await fireEvent.press(screen.getByTestId(`capture-opening-wall-chip-${openings[index]!.wallIndex}`));
  await fireEvent.changeText(screen.getByTestId('capture-opening-offset'), String(openings[index]!.offset));
  expect(screen.getByTestId('capture-opening-error').props.children).toContain(i18n.t('capture.openings.reasons.OVERLAP'));
  expect(screen.getByTestId('capture-opening-done').props.accessibilityState.disabled).toBe(true);
  await fireEvent.press(screen.getByTestId('capture-opening-done'));
  expect(useCaptureStore.getState().input!.openings).toEqual(openings);
});
it('marks retained low confidence and notes an entrance change without blocking', async () => {
  const raw = sampleScanV2();
  raw.doors[0]!.confidence = 'low';
  reviewCapture(raw, true, 'Entrance');
  const index = useCaptureStore.getState().input!.openings.findIndex((opening) => opening.type === 'DOOR');
  const screen = await renderScreen(CaptureReview);
  expect(screen.getByTestId(`capture-opening-${index}`).props.accessibilityLabel).toContain(i18n.t('capture.openings.lowConfidence'));
  await fireEvent.press(screen.getByTestId(`capture-opening-${index}`));
  expect(screen.getByText(i18n.t('capture.openings.frameHelp'))).toBeTruthy();
  expect(screen.queryByTestId('capture-opening-entrance-note')).toBeNull();
  expect(screen.getByText('Hiding this changes the entrance')).toBeTruthy();
  await fireEvent.changeText(screen.getByTestId('capture-opening-width'), '1.1');
  expect(screen.queryByTestId('capture-opening-entrance-note')).toBeNull();
  await fireEvent.press(screen.getByTestId('capture-opening-kind'));
  await fireEvent.press(screen.getByRole('radio', { name: i18n.t('capture.openings.kinds.PASSAGE') }));
  expect(screen.getByTestId('capture-opening-entrance-note')).toBeTruthy();
  expect(screen.getByTestId('capture-opening-done').props.accessibilityState.disabled).toBe(false);
  await fireEvent.press(screen.getByTestId('capture-opening-done'));
  expect(useCaptureStore.getState().input!.openings[index]).toMatchObject({ type: 'OPENING', kind: 'PASSAGE', sillHeight: 0, swing: 'NONE' });
});

it.each([
  ['en', /^Open passage · Wall/, 'Open passage, Type', 'Unknown, Hinge side and opening direction'],
  ['tr', /^Kapısız geçiş · Duvar/, 'Kapısız geçiş, Tür', 'Bilinmiyor, Menteşe tarafı ve açılış yönü'],
] as const)('renders literal opening and unknown swing labels in %s', async (language, rowName, typeLabel, swingLabel) => {
  await act(() => i18n.changeLanguage(language));
  try {
    reviewCapture(sampleScanV2(), true, 'Labels');
    const state = useCaptureStore.getState();
    const source = state.input!.openings[0]!;
    useCaptureStore.setState({ input: { ...state.input!, openings: [
      { ...source, type: 'OPENING', sillHeight: 0, swing: 'NONE' },
      { ...source, type: 'DOOR', sillHeight: 0, swing: 'NONE' },
    ] }, meta: { ...state.meta!, openings: [{}, {}] }, openingEdited: [false, false] });
    const screen = await renderScreen(CaptureReview);
    // Both rows sit on one wall, so they are also listed under "Openings to check".
    expect(screen.getByTestId('capture-opening-0').props.accessibilityLabel).toMatch(rowName);
    await fireEvent.press(screen.getByTestId('capture-opening-0'));
    expect(screen.getByRole('button', { name: typeLabel })).toBeTruthy();
    await fireEvent.press(screen.getByTestId('capture-opening-cancel'));
    await fireEvent.press(screen.getByTestId('capture-opening-1'));
    expect(screen.getByRole('button', { name: swingLabel })).toBeTruthy();
    expect(screen.queryByTestId('capture-opening-entrance-note')).toBeNull();
    expect(screen.getByText(language === 'en' ? 'Hiding this changes the entrance' : 'Gizlersen giriş kapısı değişir')).toBeTruthy();
  } finally {
    await act(() => i18n.changeLanguage('en'));
  }
});

it.each(['0.5', 'bad'])('allows leaving split mode after source width becomes %s', async (width) => {
  reviewCapture(sampleScanV2(), true, 'Split recovery');
  const index = useCaptureStore.getState().input!.openings.findIndex((opening) => opening.type === 'WINDOW');
  const screen = await renderScreen(CaptureReview);
  await fireEvent.press(screen.getByTestId(`capture-opening-${index}`));
  await fireEvent.press(screen.getByTestId('capture-opening-split'));
  await fireEvent.changeText(screen.getByTestId('capture-opening-width'), width);
  expect(screen.getByTestId('capture-opening-done').props.accessibilityState.disabled).toBe(true);
  expect(screen.getByTestId('capture-opening-split').props.accessibilityState.disabled).toBe(false);
  await fireEvent.press(screen.getByTestId('capture-opening-split'));
  expect(screen.queryByTestId('capture-split-width')).toBeNull();
  expect(screen.getByTestId('capture-opening-split').props.accessibilityState.disabled).toBe(true);
  await fireEvent.changeText(screen.getByTestId('capture-opening-width'), '1.2');
  expect(screen.getByTestId('capture-opening-done').props.accessibilityState.disabled).toBe(false);
});

it('splits a passage into a passage and door and warns when the door becomes the entrance', async () => {
  reviewCapture(sampleScanV2(), true, 'Passage');
  const state = useCaptureStore.getState();
  const source = state.input!.openings[0]!;
  useCaptureStore.setState({ input: { ...state.input!, openings: [
    { ...source, type: 'OPENING', width: 2, sillHeight: 0, swing: 'NONE', offset: 0 },
    { ...source, type: 'DOOR', width: 0.9, sillHeight: 0, swing: 'NONE', offset: 2 },
  ] }, meta: { ...state.meta!, openings: [{}, {}] }, openingEdited: [false, false] });
  const screen = await renderScreen(CaptureReview);
  await fireEvent.press(screen.getByTestId('capture-opening-0'));
  expect(screen.queryByTestId('capture-opening-entrance-note')).toBeNull();
  expect(screen.queryByTestId('capture-opening-hide-entrance-note')).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: 'Split into a door and the part beside it' }));
  expect(screen.getByText('This changes which door is the entrance.')).toBeTruthy();
  await fireEvent.press(screen.getByTestId('capture-opening-done'));
  expect(useCaptureStore.getState().input!.openings.map((opening) => opening.type)).toEqual(['OPENING', 'DOOR', 'DOOR']);
  expect(useCaptureStore.getState().input!.openings[0]).toMatchObject({ sillHeight: 0, swing: 'NONE' });
});

it('announces the save summary once per changed blocking reasons, without repeating on other edits', async () => {
  expect(Platform.OS).toBe('ios');
  reviewCapture(sampleScanV2(), true, 'Summary');
  const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => {});
  try {
    const screen = await renderScreen(CaptureReview);
    expect(announce).not.toHaveBeenCalled();
    await act(() => updateOpening(0, { width: 10 }));
    expect(announce).toHaveBeenCalledTimes(1);
    expect(announce).toHaveBeenLastCalledWith(screen.getByTestId('capture-openings-summary').props.children);
    await fireEvent.changeText(screen.getByTestId('capture-name'), 'Other name');
    await fireEvent.press(screen.getByRole('button', { name: 'Lower ceiling' }));
    expect(announce).toHaveBeenCalledTimes(1);
    await act(() => updateOpening(0, { width: 1 }));
    await act(() => updateOpening(0, { offset: 20 }));
    expect(announce).toHaveBeenCalledTimes(2);
    await act(() => updateOpening(0, { offset: 0 }));
    expect(screen.queryByTestId('capture-openings-summary')).toBeNull();
    expect(announce).toHaveBeenCalledTimes(2);
  } finally {
    announce.mockRestore();
  }
});

it('uses the current widest retained window for the hint even when another window is first', async () => {
  reviewCapture(guidanceScan(), true, 'Widest');
  const state = useCaptureStore.getState();
  const window = state.input!.openings.find((opening) => opening.type === 'WINDOW')!;
  useCaptureStore.setState({ input: { ...state.input!, openings: [{ ...window, width: 2.5 }, { ...window, width: 3.2 }] },
    meta: { ...state.meta!, openings: [{ confidence: 'high' }, { confidence: 'low' }] }, openingEdited: [false, false] });
  const screen = await renderScreen(CaptureReview);
  await fireEvent.press(screen.getByTestId('capture-opening-split-hint'));
  const canvas = jest.requireMock('../rooms/FloorPlanCanvas').FloorPlanCanvas as jest.Mock;
  expect(reviewPlan(canvas)![0].highlightOpeningId).toBe('opening-1');
  await fireEvent.press(screen.getByTestId('capture-opening-cancel'));
  await act(() => updateOpening(1, { width: 1 }));
  await fireEvent.press(screen.getByTestId('capture-opening-split-hint'));
  expect(reviewPlan(canvas)![0].highlightOpeningId).toBe('opening-0');
});
it('disables splitting under 0.6 m and uses the smaller default near the minimum', async () => {
  reviewCapture(sampleScanV2(), true, 'Small');
  const index = useCaptureStore.getState().input!.openings.findIndex((opening) => opening.type === 'WINDOW');
  updateOpening(index, { width: 0.5 });
  const screen = await renderScreen(CaptureReview);
  await fireEvent.press(screen.getByTestId(`capture-opening-${index}`));
  expect(screen.getByTestId('capture-opening-split').props.accessibilityState.disabled).toBe(true);
  await fireEvent.changeText(screen.getByTestId('capture-opening-width'), '0.7');
  await fireEvent.press(screen.getByTestId('capture-opening-split'));
  expect(Number(screen.getByTestId('capture-split-width').props.value.replace(',', '.'))).toBe(0.4);
  await fireEvent.changeText(screen.getByTestId('capture-split-width'), '0.5');
  expect(screen.getByTestId('capture-opening-done').props.accessibilityState.disabled).toBe(true);
  await fireEvent.press(screen.getByTestId('capture-opening-cancel'));
  expect(useCaptureStore.getState().input!.openings[index]!.width).toBe(0.5);
});
it('wall and swing choices commit a centered opening with an explicit offset', async () => {
  reviewCapture(sampleScanV2(), true, 'Measures');
  const index = useCaptureStore.getState().input!.openings.findIndex((opening) => opening.type === 'DOOR');
  const screen = await renderScreen(CaptureReview);
  await fireEvent.press(screen.getByTestId(`capture-opening-${index}`));
  // P3-2f6b: the wall is a chip ("Wall 2, … m").
  await fireEvent.press(screen.getByRole('radio', { name: new RegExp(`^${i18n.t('configurator.wallNumber', { number: 2 })}, `) }));
  await fireEvent.changeText(screen.getByTestId('capture-opening-offset'), '0.2');
  await fireEvent.press(screen.getByTestId('capture-opening-swing'));
  await fireEvent.press(screen.getByRole('radio', { name: i18n.t('configurator.swings.INWARD_LEFT') }));
  await fireEvent.press(screen.getByTestId('capture-opening-done'));
  expect(useCaptureStore.getState().input!.openings[index]).toMatchObject({ wallIndex: 1, offset: 0.2, swing: 'INWARD_LEFT' });
});

describe('P3-2f3 add and merge in the single-room review', () => {
  /** The sample room with the given openings and meta; returns the longest wall and another one. */
  const withOpenings = (openings: CaptureRoomInputOpening[], meta: NonNullable<ReturnType<typeof useCaptureStore.getState>['meta']>['openings'] = openings.map(() => ({}))) => {
    reviewCapture(sampleScanV2(), true, 'Add');
    const state = useCaptureStore.getState();
    useCaptureStore.setState({ input: { ...state.input!, openings }, meta: { ...state.meta!, openings: meta }, openingEdited: openings.map(() => false) });
    const walls = capturedWalls(state.input!.floorPolygon);
    const long = walls.reduce((best, wall) => wall.length > best.length ? wall : best);
    return { long, other: walls.find((wall) => wall.index !== long.index)! };
  };
  type CaptureRoomInputOpening = NonNullable<ReturnType<typeof useCaptureStore.getState>['input']>['openings'][number];
  const canvas = () => jest.requireMock('../rooms/FloorPlanCanvas').FloorPlanCanvas as jest.Mock;

  it('adds an opening from the wall list and a passage from a plan tap; both are appended, edited, checked and announced', async () => {
    const speak = jest.spyOn(AccessibilityInfo, 'announceForAccessibilityWithOptions').mockImplementation(() => {});
    try {
      const { long, other } = withOpenings([]);
      const screen = await renderScreen(CaptureReview);
      expect(reviewPlan(canvas())![0].onWall).toBeUndefined();
      await fireEvent.press(screen.getByTestId('capture-opening-add'));
      expect(screen.getByTestId('capture-opening-add-step')).toBeTruthy();
      expect(screen.getByTestId('capture-save').props.accessibilityState.disabled).toBe(true);
      expect(typeof reviewPlan(canvas())![0].onWall).toBe('function');
      await fireEvent.press(screen.getByTestId(`capture-opening-add-wall-${long.index}`));
      expect(screen.getByTestId('capture-opening-modal')).toBeTruthy();
      // P3-2f7f: a wall picked from the list starts mark mode.
      expect(await screen.findByTestId('capture-opening-mark-prompt')).toBeTruthy();
      expect(reviewPlan(canvas())![0].onWall).toBeUndefined();
      expect(screen.getByTestId('capture-save').props.accessibilityState.disabled).toBe(true);
      await fireEvent.press(screen.getByTestId('capture-opening-done'));
      let state = useCaptureStore.getState();
      expect(state.input!.openings).toEqual([{ wallIndex: long.index, type: 'DOOR', kind: 'DOOR', width: 0.9,
        height: Math.min(2.1, Math.round((state.input!.ceilingHeight - 0.05) * 1000) / 1000), sillHeight: 0,
        offset: expect.closeTo((long.length - 0.9) / 2, 9), swing: 'NONE' }]);
      expect(state.openingEdited).toEqual([true]);
      expect(state.meta!.openings).toEqual([{}]);
      const added = `Opening added: Door, Wall ${long.index + 1}`;
      expect(screen.getByTestId('capture-openings-status').props.children).toBe(added);
      expect(speak).toHaveBeenCalledWith(added, { queue: true });
      expect(screen.queryByTestId('capture-openings-check')).toBeNull();

      await fireEvent.press(screen.getByTestId('capture-opening-add-passage'));
      expect(screen.queryByTestId('capture-openings-status')).toBeNull();
      await act(() => reviewPlan(canvas())![0].onWall(other.index, 0.2));
      await fireEvent.press(screen.getByTestId('capture-opening-done'));
      state = useCaptureStore.getState();
      expect(state.input!.openings[1]).toMatchObject({ wallIndex: other.index, type: 'OPENING', kind: 'PASSAGE', offset: 0, width: 0.9,
        height: Math.round((state.input!.ceilingHeight - 0.05) * 1000) / 1000 });
      expect(state.openingEdited).toEqual([true, true]);
      expect(screen.getByTestId('capture-save').props.accessibilityState.disabled).toBe(false);
      await fireEvent.press(screen.getByTestId('capture-save'));
      await waitFor(() => expect(client.POST).toHaveBeenCalled());
      const body = (client.POST as jest.Mock).mock.calls[0]![1].body;
      expect(body.openings.map((opening: { kind?: string }) => opening.kind)).toEqual(['DOOR', 'PASSAGE']);
      body.openings.forEach((opening: object) => expect(opening).not.toHaveProperty('captureConfidence'));
    } finally {
      speak.mockRestore();
    }
  });
  it('P3-2f6a: numbered plan, selected-wall precedence, picker under the plan, no add note', async () => {
    const { long } = withOpenings([{ type: 'WINDOW', wallIndex: 1, offset: 0.2, width: 0.8, height: 1, sillHeight: 1, swing: 'NONE' }]);
    const screen = await renderScreen(CaptureReview);
    expect(reviewPlan(canvas())![0]).toMatchObject({ wallNumbers: true, wallStart: undefined });
    expect(screen.getByTestId('capture-openings-plan-help').props.children).toBe(i18n.t('capture.openings.planHelp'));
    await fireEvent.press(screen.getByTestId('capture-opening-add'));
    // One picker, rendered by the screen between the plan help and the openings card.
    expect(screen.getAllByTestId('capture-opening-add-step')).toHaveLength(1);
    const ids: string[] = [];
    const walk = (node: { props?: { testID?: string }; children?: unknown[] } | string) => {
      if (typeof node === 'string') return;
      if (node.props?.testID) ids.push(node.props.testID);
      (node.children ?? []).forEach((child) => walk(child as never));
    };
    walk(screen.root as never);
    expect(ids.indexOf('capture-openings-plan-help')).toBeLessThan(ids.indexOf('capture-opening-add-step'));
    expect(ids.indexOf('capture-opening-add-step')).toBeLessThan(ids.indexOf('capture-openings'));
    expect(screen.queryByTestId('capture-opening-add-note')).toBeNull();
    await fireEvent.press(screen.getByTestId(`capture-opening-add-wall-${long.index}`));
    expect(reviewPlan(canvas())![0]).toMatchObject({ selectedWall: long.index, wallStart: long.index });
    await fireEvent.press(screen.getByTestId('capture-opening-cancel'));
    await fireEvent.press(screen.getByTestId('capture-opening-0'));
    expect(reviewPlan(canvas())![0]).toMatchObject({ selectedWall: 1, wallStart: 1 });
  });
  it('the add step says when a wall has no room and can be cancelled', async () => {
    const { long } = withOpenings([]);
    const full = { type: 'WINDOW' as const, wallIndex: long.index, offset: 0, width: Math.min(6, long.length), height: 1, sillHeight: 1, swing: 'NONE' as const };
    useCaptureStore.setState({ input: { ...useCaptureStore.getState().input!, openings: [full] }, meta: { ...useCaptureStore.getState().meta!, openings: [{}] }, openingEdited: [false] });
    const screen = await renderScreen(CaptureReview);
    await fireEvent.press(screen.getByTestId('capture-opening-add'));
    await fireEvent.press(screen.getByTestId(`capture-opening-add-wall-${long.index}`));
    expect(screen.getByTestId('capture-opening-add-error').props.children).toBe(i18n.t('capture.openings.noRoom'));
    await fireEvent.press(screen.getByTestId('capture-opening-add-cancel'));
    expect(screen.queryByTestId('capture-opening-add-step')).toBeNull();
    expect(useCaptureStore.getState().input!.openings).toEqual([full]);
  });
  it('after "no room", a plan tap on another wall picks that wall', async () => {
    const { long, other } = withOpenings([]);
    const full = { type: 'WINDOW' as const, wallIndex: long.index, offset: 0, width: Math.min(6, long.length), height: 1, sillHeight: 1, swing: 'NONE' as const };
    useCaptureStore.setState({ input: { ...useCaptureStore.getState().input!, openings: [full] }, meta: { ...useCaptureStore.getState().meta!, openings: [{}] }, openingEdited: [false] });
    const screen = await renderScreen(CaptureReview);
    await fireEvent.press(screen.getByTestId('capture-opening-add'));
    await act(() => reviewPlan(canvas())![0].onWall(long.index, 1));
    expect(screen.getByTestId('capture-opening-add-error')).toBeTruthy();
    await act(() => reviewPlan(canvas())![0].onWall(other.index, other.length / 2));
    expect(screen.queryByTestId('capture-opening-add-step')).toBeNull();
    expect(screen.getByTestId(`capture-opening-wall-chip-${other.index}`).props.accessibilityState.selected).toBe(true);
    await fireEvent.press(screen.getByTestId('capture-opening-done'));
    expect(useCaptureStore.getState().input!.openings[1]).toMatchObject({ wallIndex: other.index, offset: expect.closeTo((other.length - 0.9) / 2, 9) });
  });
  it('merges neighbours at the lower index, rebuilding meta and edited flags in one update, and announces the width', async () => {
    const speak = jest.spyOn(AccessibilityInfo, 'announceForAccessibilityWithOptions').mockImplementation(() => {});
    try {
      reviewCapture(sampleScanV2(), true, 'Merge');
      const walls = capturedWalls(useCaptureStore.getState().input!.floorPolygon);
      const long = walls.reduce((best, wall) => wall.length > best.length ? wall : best);
      const other = walls.find((wall) => wall.index !== long.index)!;
      const x: CaptureRoomInputOpening = { type: 'WINDOW', wallIndex: other.index, offset: 0, width: 0.6, height: 1, sillHeight: 1, swing: 'NONE' };
      const a: CaptureRoomInputOpening = { type: 'WINDOW', wallIndex: long.index, offset: 0.5, width: 1, height: 1.2, sillHeight: 1, swing: 'NONE', captureConfidence: 'medium' };
      const b: CaptureRoomInputOpening = { type: 'DOOR', wallIndex: long.index, offset: 1.6, width: 1.4, height: 2.1, sillHeight: 0, swing: 'INWARD_LEFT', captureConfidence: 'low' };
      withOpenings([x, a, b], [{ confidence: 'high' }, { confidence: 'medium' }, { confidence: 'low' }]);
      useCaptureStore.setState({ openingEdited: [true, false, false] });
      const screen = await renderScreen(CaptureReview);
      await fireEvent.press(screen.getByTestId('capture-opening-1'));
      await fireEvent.press(screen.getByTestId('capture-opening-merge-2'));
      expect(screen.queryByTestId('capture-opening-modal')).toBeNull();
      const state = useCaptureStore.getState();
      const merged = { type: 'DOOR', kind: 'DOOR', wallIndex: long.index, offset: 0.5, width: 2.5, sillHeight: 0, height: 2.2, swing: 'NONE' };
      expect(state.input!.openings).toEqual([x, merged]);
      // A review merge carries no RoomPlan confidence (§3.2).
      expect(state.meta!.openings).toEqual([{ confidence: 'high' }, {}]);
      expect(state.openingEdited).toEqual([true, true]);
      expect(screen.getByTestId('capture-openings-status').props.children).toBe('Openings merged: 2.50 m');
      expect(speak).toHaveBeenCalledWith('Openings merged: 2.50 m', { queue: true });
      expect(reviewPlan(canvas())![0].highlightOpeningId).toBeUndefined();
      await fireEvent.press(screen.getByTestId('capture-save'));
      await waitFor(() => expect(client.POST).toHaveBeenCalled());
      const body = (client.POST as jest.Mock).mock.calls[0]![1].body;
      expect(body.openings[1]).toEqual(merged);
      expect(body.openings[1]).not.toHaveProperty('captureConfidence');
    } finally {
      speak.mockRestore();
    }
  });
  it('a store merge with a confidence on one side only has none; a manual part keeps its manual meta', () => {
    const { long } = withOpenings([]);
    const a: CaptureRoomInputOpening = { type: 'WINDOW', wallIndex: long.index, offset: 0.5, width: 1, height: 1.2, sillHeight: 1, swing: 'NONE', captureConfidence: 'medium' };
    const b: CaptureRoomInputOpening = { type: 'DOOR', wallIndex: long.index, offset: 1.6, width: 1.4, height: 2.1, sillHeight: 0, swing: 'NONE' };
    withOpenings([a, b], [{ confidence: 'medium' }, { manual: true, method: 'arRaycast' }]);
    expect(mergeOpenings(0, 1)).toBe(true);
    let state = useCaptureStore.getState();
    expect(state.input!.openings[0]).not.toHaveProperty('captureConfidence');
    expect(state.meta!.openings).toEqual([{ manual: true, method: 'arRaycast' }]);
    withOpenings([a, b], [{ confidence: 'medium' }, {}]);
    expect(mergeOpenings(1, 0)).toBe(true);
    state = useCaptureStore.getState();
    expect(state.meta!.openings).toEqual([{}]);
    expect(state.openingEdited).toEqual([true]);
  });
  it('P3-2f6c: a store merge with the edited draft applies it first in the same update; edited flag and meta stay consistent', async () => {
    const { long } = withOpenings([]);
    const x: CaptureRoomInputOpening = { type: 'WINDOW', wallIndex: (long.index + 1) % 4, offset: 0, width: 0.6, height: 1, sillHeight: 1, swing: 'NONE' };
    const a: CaptureRoomInputOpening = { type: 'WINDOW', wallIndex: long.index, offset: 0.5, width: 1, height: 1.2, sillHeight: 1, swing: 'NONE', captureConfidence: 'medium' };
    const b: CaptureRoomInputOpening = { type: 'DOOR', wallIndex: long.index, offset: 1.6, width: 1.4, height: 2.1, sillHeight: 0, swing: 'NONE', captureConfidence: 'low' };
    withOpenings([x, a, b], [{ confidence: 'high' }, { confidence: 'medium' }, { confidence: 'low' }]);
    const setState = jest.spyOn(useCaptureStore, 'setState');
    try {
      // The draft widened into its neighbour (an OVERLAP with b only): applied, then merged.
      expect(mergeOpenings(1, 2, { ...a, width: 2.7, id: 'ignored' } as never)).toBe(true);
      expect(setState).toHaveBeenCalledTimes(1);
    } finally {
      setState.mockRestore();
    }
    const state = useCaptureStore.getState();
    expect(state.input!.openings[1]).toMatchObject({ offset: 0.5, width: 2.7, type: 'WINDOW' });
    expect(state.input!.openings[1]).not.toHaveProperty('captureConfidence');
    expect(state.input!.openings[1]).not.toHaveProperty('id');
    expect(state.openingEdited).toEqual([false, true]);
    expect(state.meta!.openings).toEqual([{ confidence: 'high' }, {}]);
    // With the editor's original: refused once the opening at that index is no longer the one the editor opened on.
    withOpenings([x, a, b], [{ confidence: 'high' }, { confidence: 'medium' }, { confidence: 'low' }]);
    expect(mergeOpenings(1, 2, { ...a, width: 2.7 }, { ...a, offset: 0.4 })).toBe(false);
    expect(useCaptureStore.getState().input!.openings).toEqual([x, a, b]);
    expect(mergeOpenings(1, 2, { ...a, width: 2.7 }, a)).toBe(true);
    // A draft with another blocking issue is refused, and nothing changes.
    withOpenings([x, a, b], [{ confidence: 'high' }, { confidence: 'medium' }, { confidence: 'low' }]);
    expect(mergeOpenings(1, 2, { ...a, height: 7 })).toBe(false);
    expect(useCaptureStore.getState().input!.openings).toEqual([x, a, b]);
    // In the review: widen into the door and merge without "Bitti".
    const screen = await renderScreen(CaptureReview);
    await fireEvent.press(screen.getByTestId('capture-opening-1'));
    await fireEvent.press(screen.getByTestId('capture-opening-anchor'));
    await fireEvent.press(screen.getByTestId('capture-opening-anchor-option-start'));
    await fireEvent.changeText(screen.getByTestId('capture-opening-width'), '2.7');
    await fireEvent.press(screen.getByTestId('capture-opening-merge-2'));
    expect(screen.queryByTestId('capture-opening-modal')).toBeNull();
    expect(useCaptureStore.getState().input!.openings[1]).toMatchObject({ offset: 0.5, width: 2.7 });
  });
  it('a store merge is refused while saving, after the room is saved and when the result is invalid; allowed at 20 openings', () => {
    const { long, other } = withOpenings([]);
    const a: CaptureRoomInputOpening = { type: 'WINDOW', wallIndex: long.index, offset: 0.5, width: 1, height: 1.2, sillHeight: 1, swing: 'NONE' };
    const b: CaptureRoomInputOpening = { type: 'DOOR', wallIndex: long.index, offset: 1.6, width: 1.4, height: 2.1, sillHeight: 0, swing: 'NONE' };
    withOpenings([a, b]);
    useCaptureStore.setState({ saving: true });
    expect(mergeOpenings(0, 1)).toBe(false);
    useCaptureStore.setState({ saving: false, roomId: 'saved' });
    expect(mergeOpenings(0, 1)).toBe(false);
    // A third opening in the 0.1 m gap: the merged span would overlap it.
    const gap: CaptureRoomInputOpening = { ...a, offset: 1.5, width: 0.1 };
    withOpenings([a, { ...b, offset: 1.8 }, { ...gap, width: 0.3 }]);
    expect(mergeOpenings(0, 1)).toBe(false);
    expect(useCaptureStore.getState().input!.openings).toHaveLength(3);
    const rest = Array.from({ length: 18 }, (_, i): CaptureRoomInputOpening => ({ ...a, wallIndex: other.index, offset: i * 0.01, width: 0.3 }));
    withOpenings([a, b, ...rest]);
    expect(mergeOpenings(0, 1)).toBe(true);
    expect(useCaptureStore.getState().input!.openings).toHaveLength(19);
  });
  it('the store refuses an add at 20 openings or over another opening, and a merge of non-neighbours', () => {
    const { long, other } = withOpenings([]);
    const door = { type: 'DOOR' as const, wallIndex: long.index, offset: 0, width: 0.9, height: 2, sillHeight: 0, swing: 'NONE' as const };
    expect(addOpening(door)).toBe(true);
    expect(addOpening({ ...door, offset: 0.5 })).toBe(false);
    expect(addOpening({ ...door, wallIndex: other.index, captureConfidence: 'low' })).toBe(true);
    expect(useCaptureStore.getState().input!.openings[1]).not.toHaveProperty('captureConfidence');
    expect(mergeOpenings(0, 1)).toBe(false);
    // The count is checked first, so the twenty need not be a valid layout.
    const twenty = Array.from({ length: 20 }, () => door);
    useCaptureStore.setState({ input: { ...useCaptureStore.getState().input!, openings: twenty } });
    expect(addOpening({ ...door, wallIndex: other.index, offset: 2 })).toBe(false);
    useCaptureStore.setState({ roomId: 'saved' });
    expect(addOpening(door)).toBe(false);
  });
});

it('distinguishes active and current consent, with fixed legacy v2 and older API fallback', () => {
  expect(captureConsentRequiredVersion(undefined)).toBe(CAPTURE_CONSENT_TEXT_VERSION);
  expect(captureConsentRequiredVersion({})).toBe(CAPTURE_CONSENT_TEXT_VERSION);
  expect(captureConsentRequiredVersion({ consentRequirements: { CAPTURE: 5, DETECTOR: 1, OBJECT_PHOTOS: 1, OBJECT_PHOTOS_GEN: 1, TRAINING: 1 } })).toBe(5);
  expect(hasActiveCaptureConsent(undefined)).toBe(false);
  expect(hasCurrentCaptureConsent(undefined, 2)).toBe(false);
  expect(hasCurrentCaptureConsent([consent], 2)).toBe(true);
  expect(hasCurrentCaptureConsent([{ ...consent, textVersion: null }], 3)).toBe(false);
  const outdated = { ...consent, textVersion: 1 };
  expect(hasActiveCaptureConsent([outdated])).toBe(true);
  expect(hasCurrentCaptureConsent([outdated], 2)).toBe(false);
  expect(hasCurrentCaptureConsent([outdated, { ...consent, textVersion: 3 }], 3)).toBe(true);
  expect(hasCurrentCaptureConsent([{ ...consent, textVersion: 3, withdrawnAt: 'now' }], 2)).toBe(false);
  expect(hasActiveCaptureConsent([{ ...consent, type: 'PRIVACY' }])).toBe(false);
  expect(hasCurrentCaptureConsent([{ ...consent, type: 'PRIVACY', textVersion: 3 }], 2)).toBe(false);
});

it.each(['en', 'tr'])('asks for re-consent in %s, reuses the scan and saves the displayed version', async (language) => {
  await act(() => i18n.changeLanguage(language));
  try {
    const account = me(true, [{ ...consent, textVersion: 1 }]);
    (useMe as jest.Mock).mockReturnValue({ ...account, data: { ...account.data, consentRequirements: { CAPTURE: 2 } } });
    reviewCapture(sampleScanV2(), false, 'Kept scan', storedScan.id);
    const input = useCaptureStore.getState().input;
    const native = jest.spyOn(captureNative, 'startCapture');
    try {
      const screen = await renderScreen(Capture);
      expect(screen.getByTestId('capture-reconsent').props.children).toBe(i18n.t('capture.reconsent'));
      expect(screen.getByTestId('capture-consent')).toBeTruthy();
      expect(screen.getByTestId('capture-start').props.accessibilityState.disabled).toBe(true);
      await fireEvent.press(screen.getByTestId('capture-consent'));
      await fireEvent.press(screen.getByTestId('capture-start'));
      expect(native).not.toHaveBeenCalled();
      expect(useCaptureStore.getState().input).toBe(input);
      expect(useCaptureStore.getState().rawScanId).toBe(storedScan.id);
      await act(async () => { await saveCapture(); });
      expect(client.POST).toHaveBeenCalledWith('/api/v1/rooms/capture', { body: expect.objectContaining({ consent: true, consentVersion: 4 }) });
    } finally { native.mockRestore(); }
  } finally { await act(() => i18n.changeLanguage('en')); }
});

it.each([
  { consents: [] },
  { consents: [{ ...consent, textVersion: 1 }] },
  { consents: [{ ...consent, textVersion: 4 }] },
])('blocks scanning when the server needs newer text, even with current consent: %j', async ({ consents }) => {
  const account = me(true, consents);
  (useMe as jest.Mock).mockReturnValue({ ...account, data: { ...account.data, consentRequirements: { CAPTURE: 5 } } });
  const native = jest.spyOn(captureNative, 'startCapture');
  try {
    const screen = await renderScreen(Capture);
    expect(screen.getByTestId('capture-update-required').props.children).toBe('Update the app to continue scanning.');
    expect(screen.queryByTestId('capture-consent')).toBeNull();
    for (const id of ['capture-start', 'capture-sample']) {
      expect(screen.getByTestId(id).props.accessibilityState.disabled).toBe(true);
      await fireEvent.press(screen.getByTestId(id));
    }
    expect(native).not.toHaveBeenCalled();
    expect(router.replace).not.toHaveBeenCalled();
    expect(useCaptureStore.getState().input).toBeNull();
  } finally { native.mockRestore(); }
});

it.each(['en', 'tr'])('keeps review data on OUTDATED in %s without navigating or retrying', async (language) => {
  await act(() => i18n.changeLanguage(language));
  try {
    const error = new ApiError(400, 'CAPTURE_CONSENT_OUTDATED', 'Old text', { requiredVersion: 5 });
    expect(captureErrorRoute(error)).toBe('outdated');
    reviewCapture(sampleScanV2(), true, 'Kept', storedScan.id);
    const before = useCaptureStore.getState();
    (client.POST as jest.Mock).mockResolvedValueOnce({
      error: { code: error.code, message: error.message, details: error.details },
      response: { ok: false, status: 400 },
    });
    (queryClient.invalidateQueries as jest.Mock).mockImplementationOnce(async () => {
      const account = me(true, [consent]);
      (useMe as jest.Mock).mockReturnValue({ ...account, data: { ...account.data, consentRequirements: { CAPTURE: 5 } } });
    });
    const screen = await renderScreen(CaptureReview);
    await fireEvent.press(screen.getByTestId('capture-save'));
    await waitFor(() => expect(screen.getByTestId('capture-update-required').props.children).toBe(i18n.t('capture.updateRequired')));
    expect(useCaptureStore.getState()).toMatchObject({ input: before.input, meta: before.meta, hints: before.hints, name: 'Kept', rawScanId: storedScan.id, roomId: null, saving: false });
    expect(router.replace).not.toHaveBeenCalled();
    expect(router.push).not.toHaveBeenCalled();
    expect(queryClient.invalidateQueries).toHaveBeenCalledWith({ queryKey: ['me'], refetchType: 'all' });
    expect(screen.getByTestId('capture-save').props.accessibilityState.disabled).toBe(true);
    await fireEvent.press(screen.getByTestId('capture-save'));
    expect(client.POST).toHaveBeenCalledTimes(1);
    await screen.unmount();
    const capture = await renderScreen(Capture);
    expect(capture.getByTestId('capture-update-required').props.children).toBe(i18n.t('capture.updateRequired'));
    expect(capture.getByTestId('capture-start').props.accessibilityState.disabled).toBe(true);
    await fireEvent.press(capture.getByTestId('capture-start'));
    await capture.unmount();
    const revisit = await renderScreen(CaptureReview);
    expect(revisit.getByTestId('capture-save').props.accessibilityState.disabled).toBe(true);
    await fireEvent.press(revisit.getByTestId('capture-save'));
    expect(client.POST).toHaveBeenCalledTimes(1);
  } finally { await act(() => i18n.changeLanguage('en')); }
});

it.each(['en', 'tr'])('shows the newest active grant date in %s and still withdraws outdated consent', async (language) => {
  await act(() => i18n.changeLanguage(language));
  try {
    const newest = { ...consent, textVersion: 1, grantedAt: '2026-10-11T12:00:00Z' };
    (useMe as jest.Mock).mockReturnValue(me(true, [
      { ...consent, textVersion: 2, grantedAt: '2026-10-12T12:00:00Z', withdrawnAt: '2026-10-12T13:00:00Z' },
      newest,
      { ...consent, textVersion: 1 },
    ]));
    const screen = await renderScreen(Settings);
    expect(screen.getByText(i18n.t('capture.consentGiven', { date: new Date(newest.grantedAt).toLocaleDateString(language) }))).toBeTruthy();
    expect(screen.getByText(i18n.t('capture.consentNeedsConfirmation'))).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: new RegExp(`^${i18n.t('capture.settingsConsent')}`) }));
    await fireEvent.press(screen.getByRole('button', { name: i18n.t('capture.withdraw') }));
    await waitFor(() => expect(client.POST).toHaveBeenCalledWith('/api/v1/users/me/consents/capture/withdraw'));
  } finally { await act(() => i18n.changeLanguage('en')); }
});

it('does not continue an existing review with outdated consent until the checkbox is ticked', async () => {
  (useMe as jest.Mock).mockReturnValue(me(true, [{ ...consent, textVersion: 1 }]));
  reviewCapture(sampleScanV2(), true, 'Existing review', storedScan.id);
  const before = useCaptureStore.getState();
  const native = jest.spyOn(captureNative, 'startCapture');
  try {
    const screen = await renderScreen(Capture);
    expect(screen.getByTestId('capture-start').props.accessibilityState.disabled).toBe(true);
    // v1 → v4: the v3 (colours) and v4 (pending home scans) changes are both listed.
    expect(screen.getAllByTestId('capture-consent-change')).toHaveLength(2);
    await fireEvent.press(screen.getByTestId('capture-start'));
    expect(router.replace).not.toHaveBeenCalled();
    expect(native).not.toHaveBeenCalled();
    expect(client.POST).not.toHaveBeenCalled();
    expect(useCaptureStore.getState()).toBe(before);
  } finally { native.mockRestore(); }
});

it('learns a higher requirement on REQUIRED and blocks returning to review', async () => {
  reviewCapture(sampleScanV2(), false, 'Kept scan', storedScan.id);
  const before = useCaptureStore.getState();
  (client.POST as jest.Mock).mockResolvedValueOnce({
    error: { code: 'CAPTURE_CONSENT_REQUIRED', message: 'Consent required', details: { requiredVersion: 5 } },
    response: { ok: false, status: 400 },
  });
  (queryClient.invalidateQueries as jest.Mock).mockImplementationOnce(async () => {
    const account = me(true, [{ ...consent, textVersion: 1 }]);
    (useMe as jest.Mock).mockReturnValue({ ...account, data: { ...account.data, consentRequirements: { CAPTURE: 5 } } });
  });
  const review = await renderScreen(CaptureReview);
  await fireEvent.press(review.getByTestId('capture-save'));
  await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/rooms/capture'));
  expect(queryClient.invalidateQueries).toHaveBeenCalledWith({ queryKey: ['me'], refetchType: 'all' });
  await review.unmount();
  const capture = await renderScreen(Capture);
  expect(capture.getByTestId('capture-update-required').props.children).toBe(i18n.t('capture.updateRequired'));
  expect(capture.getByTestId('capture-start').props.accessibilityState.disabled).toBe(true);
  await fireEvent.press(capture.getByTestId('capture-start'));
  expect(router.replace).toHaveBeenCalledTimes(1);
  expect(client.POST).toHaveBeenCalledTimes(1);
  expect(useCaptureStore.getState()).toMatchObject({ input: before.input, meta: before.meta, rawScanId: storedScan.id, roomId: null });
});

it.each([1, null, 2, 3])('lists only published changes after newest active version %s up to the displayed text', async (textVersion) => {
  const originalChanges = { ...i18n.getResourceBundle('en', 'translation').capture.consentChanges };
  const version = jest.replaceProperty(consentCopy as { CAPTURE_CONSENT_TEXT_VERSION: number }, 'CAPTURE_CONSENT_TEXT_VERSION', 3);
  i18n.addResource('en', 'translation', 'capture.consentChanges.v2', 'Test-only previous change.');
  i18n.addResource('en', 'translation', 'capture.consentChanges.v3', 'Average room colours are now included.');
  i18n.addResource('en', 'translation', 'capture.consentChanges.v4', 'A future change.');
  try {
    const account = me(true, [
      { ...consent, textVersion: 4, withdrawnAt: 'now' },
      { ...consent, textVersion },
      { ...consent, textVersion: 1, grantedAt: '2026-10-01' },
    ]);
    (useMe as jest.Mock).mockReturnValue({ ...account, data: { ...account.data, consentRequirements: { CAPTURE: 3 } } });
    const screen = await renderScreen(Capture);
    if (textVersion === 3) {
      expect(screen.queryByTestId('capture-reconsent')).toBeNull();
      expect(screen.queryByTestId('capture-consent-change')).toBeNull();
    } else {
      expect(screen.getAllByTestId('capture-consent-change')).toHaveLength(textVersion === 1 ? 2 : 1);
      if (textVersion === 1) expect(screen.getByText('• Test-only previous change.')).toBeTruthy();
      else expect(screen.queryByText('• Test-only previous change.')).toBeNull();
      expect(screen.getByText('• Average room colours are now included.')).toBeTruthy();
    }
    expect(screen.queryByText('• A future change.')).toBeNull();
    expect(screen.queryByText('capture.consentChanges.v2')).toBeNull();
  } finally {
    version.restore();
    i18n.getResourceBundle('en', 'translation').capture.consentChanges = originalChanges;
  }
});

it.each(['en', 'tr'])('announces the grant date in the consent row and shows the update notice in %s', async (language) => {
  await act(() => i18n.changeLanguage(language));
  try {
    const account = me(true, [{ ...consent, textVersion: 1 }]);
    (useMe as jest.Mock).mockReturnValue({ ...account, data: { ...account.data, consentRequirements: { CAPTURE: 5 } } });
    const screen = await renderScreen(Settings);
    const date = i18n.t('capture.consentGiven', { date: new Date(consent.grantedAt).toLocaleDateString(language) });
    const row = screen.getByRole('button', { name: `${i18n.t('capture.settingsConsent')}. ${date}\n${i18n.t('capture.updateRequired')}, ${i18n.t('capture.withdraw')}` });
    expect(row.props.accessibilityLabel).toContain(date);
    expect(screen.getByText(i18n.t('capture.updateRequired'))).toBeTruthy();
    expect(screen.queryByText(i18n.t('capture.consentNeedsConfirmation'))).toBeNull();
    await fireEvent.press(row);
    expect(screen.getByRole('button', { name: i18n.t('capture.withdraw') })).toBeTruthy();
  } finally { await act(() => i18n.changeLanguage('en')); }
});

it.each(['en', 'tr'] as const)('review shows canonical types and raw unknown fallback in %s', async (language) => {
  await i18n.changeLanguage(language);
  const raw = sampleScanV2();
  raw.objects[0]!.attributes = { sofaType: 'lShaped' };
  raw.objects[1]!.category = 'future_label';
  raw.objects.push({ ...raw.objects[1]!, identifier: 'unknown', category: 'unknown' });
  reviewCapture(raw, true, 'Types');
  const screen = await renderScreen(CaptureReview);
  expect(screen.getByTestId('capture-object-0').props.accessibilityLabel).toContain(language === 'tr' ? 'Köşe koltuk' : 'Corner sofa');
  expect(screen.getByTestId('capture-object-1').props.accessibilityLabel).toContain('future_label');
  expect(screen.getByTestId('capture-object-2').props.accessibilityLabel).toContain(language === 'tr' ? 'Bilinmeyen eşya' : 'Unknown item');
});

it('manual marks leave the phone only as objects/openings with no placement or camera metadata in the POST', async () => {
  const raw = sampleScanV2();
  raw.marks = [
    { key: 'lighting.chandelier', anchor: 'CEILING', surface: 'ceiling', position: [2, 2.7, 2], method: 'arRaycast', reseated: true, arDeltaCm: 3 },
    { key: 'openings.glass_door', anchor: 'WALL', surface: 'wall', position: [1, 1, 0], surfaceId: 'south', method: 'capturedRoom', reseated: true },
  ];
  reviewCapture(raw, true, 'Marked room');
  (client.POST as jest.Mock).mockResolvedValue({ data: { id: 'manual-room' }, response: { ok: true, status: 201 } });
  (createDesign as jest.Mock).mockResolvedValue({ id: 'manual-design' });
  await saveCapture();
  const body = (client.POST as jest.Mock).mock.calls.find(([path]) => path === '/api/v1/rooms/capture')![1].body;
  expect(body.capturedObjects[0]).toMatchObject({ category: 'lighting.chandelier', source: 'MANUAL', anchor: 'CEILING' });
  expect(body.capturedObjects[0]).not.toHaveProperty('rawCategory');
  expect(JSON.stringify(body)).not.toMatch(/marks|method|surfaceId|arDeltaCm|reseated|cameraTransform|intrinsics|imageResolution|displayTransform|trackingState|capturedImage|depthMap|pixelBuffer/);
});

function coloredScan() {
  const raw = sampleScanV2();
  raw.surfaceColors = { floor: '#dddddd', ceiling: '#ffffff' };
  raw.walls[0]!.colorHex = '#ff0000';
  raw.objects[0]!.colorHex = '#334455';
  return raw;
}
it.each([true, false])('colour privacy allow-list and denylist with saveColors=%s', async (saveColors) => {
  reviewCapture(coloredScan(), true, 'Colours');
  const original = useCaptureStore.getState().input;
  useCaptureStore.setState({ saveColors });
  applyObjectCorrection(0, { category: 'seating.corner_sofa', visible: false });
  await saveCapture();
  const body = (client.POST as jest.Mock).mock.calls[0]![1].body;
  expect(Object.keys(body).sort()).toEqual(['name', 'ceilingHeight', 'floorPolygon', 'openings', 'capturedObjects', 'consent', 'consentVersion', ...(saveColors ? ['surfaceColors'] : [])].sort());
  const keys = ['category', 'rawCategory', 'width', 'depth', 'height', 'position', 'rotationY', 'visible', 'userCorrected', 'source'];
  expect(Object.keys(body.capturedObjects[0]).sort()).toEqual([...keys, ...(saveColors ? ['colorHex'] : [])].sort());
  expect(Object.keys(body.capturedObjects[1]).sort()).toEqual(keys.sort());
  expect(body.capturedObjects[0]).toMatchObject({ visible: false, category: 'seating.corner_sofa' });
  if (saveColors) {
    expect(body.surfaceColors).toEqual({ floor: '#dddddd', ceiling: '#ffffff', walls: [{ wallIndex: 0, colorHex: '#ff0000' }] });
    expect(Object.keys(body.surfaceColors).sort()).toEqual(['ceiling', 'floor', 'walls']);
    expect(Object.keys(body.surfaceColors.walls[0]).sort()).toEqual(['colorHex', 'wallIndex']);
    expect(body.capturedObjects[0].colorHex).toBe('#334455');
  } else expect(JSON.stringify(body)).not.toMatch(/colorHex|surfaceColors/);
  expect(JSON.stringify(body)).not.toMatch(/capturedImage|pixel|depthMap|pointCloud|mesh|usdz|sourceId|identifier|attributes|confidence|meta|probe|camera|intrinsics|marks|arDeltaCm/);
  expect(original!.capturedObjects[0]!.colorHex).toBe('#334455');
  expect(useCaptureStore.getState().input!.capturedObjects[0]!.colorHex).toBe('#334455');
});
it('shows localized swatches and strips raw colours exactly once on switch-off, restoring only the upload', async () => {
  const strip = jest.spyOn(rawScans, 'stripRoomScanColors').mockResolvedValue(undefined);
  try {
    reviewCapture(coloredScan(), true, 'Colours', storedScan.id);
    const input = useCaptureStore.getState().input;
    const screen = await renderScreen(CaptureReview);
    expect(screen.getByLabelText(`${i18n.t('capture.colors.floor')}: ${i18n.t('capture.colors.names.lightGray')}`)).toBeTruthy();
    await fireEvent(screen.getByTestId('capture-save-colors'), 'valueChange', false);
    await waitFor(() => expect(strip).toHaveBeenCalledTimes(1));
    expect(strip).toHaveBeenCalledWith('customer', storedScan.id);
    expect(useCaptureStore.getState().saveColors).toBe(false);
    await fireEvent(screen.getByTestId('capture-save-colors'), 'valueChange', true);
    expect(strip).toHaveBeenCalledTimes(1);
    expect(useCaptureStore.getState().input).toBe(input);
    expect(useCaptureStore.getState().saveColors).toBe(true);
    await fireEvent.press(screen.getByTestId('capture-object-0'));
    expect(screen.getAllByLabelText(`${i18n.t('capture.colors.color')}: ${i18n.t('capture.colors.names.blue')}`).length).toBeGreaterThan(0);
    await fireEvent.press(screen.getByTestId('capture-object-cancel'));
    await fireEvent.press(screen.getByTestId('capture-save'));
    await waitFor(() => expect(client.POST).toHaveBeenCalled());
    expect((client.POST as jest.Mock).mock.calls[0]![1].body.surfaceColors.floor).toBe('#dddddd');
    expect(strip).toHaveBeenCalledTimes(1);
  } finally { strip.mockRestore(); }
});
it('shows an empty colour card without a switch', async () => {
  reviewCapture(sampleScanV2(), true, 'No colours');
  const screen = await renderScreen(CaptureReview);
  expect(screen.getByText(i18n.t('capture.colors.empty'))).toBeTruthy();
  expect(screen.queryByTestId('capture-save-colors')).toBeNull();
});
it('routes supported OUTDATED to consent and retains review geometry for the v3 regrant', async () => {
  reviewCapture(coloredScan(), false, 'Kept colours', storedScan.id);
  const input = useCaptureStore.getState().input;
  (client.POST as jest.Mock).mockResolvedValueOnce({ error: { code: 'CAPTURE_CONSENT_OUTDATED', message: 'Colours need v3', details: { requiredVersion: 3 } }, response: { ok: false, status: 400 } });
  const screen = await renderScreen(CaptureReview);
  await fireEvent.press(screen.getByTestId('capture-save'));
  await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/rooms/capture'));
  expect(useCaptureStore.getState()).toMatchObject({ input, consent: false, rawScanId: storedScan.id });
  expect(queryClient.invalidateQueries).toHaveBeenCalledWith({ queryKey: ['me'], refetchType: 'all' });
});
it('requires v4 locally with a v2 API and shows the approved change once', async () => {
  expect(captureConsentRequiredVersion({ consentRequirements: { CAPTURE: 2, DETECTOR: 1, OBJECT_PHOTOS: 1, OBJECT_PHOTOS_GEN: 1, TRAINING: 1 } })).toBe(4);
  (useMe as jest.Mock).mockReturnValue(me(true, [{ ...consent, textVersion: 3 }]));
  const screen = await renderScreen(Capture);
  expect(screen.getByTestId('capture-reconsent')).toBeTruthy();
  expect(screen.getAllByTestId('capture-consent-change')).toHaveLength(1);
  expect(screen.getByTestId('capture-consent-change').props.children.join('')).toContain(i18n.t('capture.consentChanges.v4'));
});

it('blocks pending save/share, keeps uploads off after strip failure and offers retry', async () => {
  let reject!: (error: Error) => void;
  const strip = jest.spyOn(rawScans, 'stripRoomScanColors').mockImplementation(() => new Promise((_resolve, fail) => { reject = fail; }));
  try {
    reviewCapture(coloredScan(), true, 'Pending raw', storedScan.id);
    const screen = await renderScreen(CaptureReview);
    await fireEvent(screen.getByTestId('capture-save-colors'), 'valueChange', false);
    expect(useCaptureStore.getState().colorStripPending).toBe(true);
    expect(screen.getByTestId('capture-save').props.accessibilityState.disabled).toBe(true);
    expect(screen.getByTestId('capture-share-raw').props.accessibilityState.disabled).toBe(true);
    await act(async () => { expect(await saveCapture()).toBeNull(); });
    expect(client.POST).not.toHaveBeenCalled();
    await act(async () => { reject(new Error('protected file')); });
    expect(useCaptureStore.getState()).toMatchObject({ colorStripPending: false, saveColors: false, colorStripError: true });
    expect(screen.getByTestId('capture-save').props.accessibilityState.disabled).toBe(false);
    expect(screen.getByTestId('capture-color-strip-error').props.children).toBe(i18n.t('capture.colors.stripError'));
    expect(screen.getByTestId('capture-color-strip-retry')).toBeTruthy();
    await act(async () => { await saveCapture(); });
    const failedStripBody = (client.POST as jest.Mock).mock.calls[0]![1].body;
    expect(JSON.stringify(failedStripBody)).not.toMatch(/surfaceColors|colorHex/);
    strip.mockResolvedValueOnce(undefined);
    await fireEvent.press(screen.getByTestId('capture-color-strip-retry'));
    await waitFor(() => expect(useCaptureStore.getState().colorStripError).toBe(false));
    expect(strip).toHaveBeenCalledTimes(2);
    expect(useCaptureStore.getState().saveColors).toBe(false);
    await act(async () => { await saveCapture(); });
    const body = (client.POST as jest.Mock).mock.calls[0]![1].body;
    expect(JSON.stringify(body)).not.toMatch(/surfaceColors|colorHex/);
  } finally { strip.mockRestore(); }
});

it('shows a raw-colour switch even when only a glass-door mark had colour', async () => {
  const raw = sampleScanV2();
  raw.marks = [{ key: 'openings.glass_door', anchor: 'WALL', surface: 'wall', position: [1, 1, 0], method: 'capturedRoom', reseated: true, colorHex: '#123456' }];
  reviewCapture(raw, true, 'Raw only', storedScan.id);
  expect(useCaptureStore.getState().rawHasColors).toBe(true);
  expect(useCaptureStore.getState().input!.surfaceColors).toBeUndefined();
  expect(useCaptureStore.getState().input!.capturedObjects.every((o) => !o.colorHex)).toBe(true);
  const strip = jest.spyOn(rawScans, 'stripRoomScanColors').mockResolvedValue(undefined);
  try {
    const screen = await renderScreen(CaptureReview);
    const empty = screen.getByText(i18n.t('capture.colors.nothingToShow'));
    expect(empty.props.maxFontSizeMultiplier).toBe(MAX_FONT_SCALE);
    await fireEvent(screen.getByTestId('capture-save-colors'), 'valueChange', false);
    await waitFor(() => expect(strip).toHaveBeenCalledWith('customer', storedScan.id));
    expect(useCaptureStore.getState().saveColors).toBe(false);
  } finally { strip.mockRestore(); }
});
it('groups each floor swatch into one accessible element', async () => {
  reviewCapture(coloredScan(), true, 'Accessible colours');
  const screen = await renderScreen(CaptureReview);
  const label = `${i18n.t('capture.colors.floor')}: ${i18n.t('capture.colors.names.lightGray')}`;
  const swatches = screen.getAllByLabelText(label);
  expect(swatches).toHaveLength(1);
  expect(swatches[0]!.props.accessible).toBe(true);
  expect(screen.getByText(i18n.t('capture.colors.floor')).props.accessible).toBe(false);
});
it.each(['en', 'tr'])('uses the approved v3 checkbox label in %s', async (language) => {
  await act(() => i18n.changeLanguage(language));
  try {
    const screen = await renderScreen(Capture);
    expect(screen.getByTestId('capture-consent').props.accessibilityLabel).toBe(language === 'tr'
      ? 'Oda taramamın (geometri, eşya türleri ve renkler) işlenmesine ve kaydedilmesine izin veriyorum.'
      : 'I consent to processing and saving my room scan (geometry, item types and colours).');
  } finally { await act(() => i18n.changeLanguage('en')); }
});

it('building part switches, live ceiling edits, geometry-only payload and summary alignment', async () => {
  reviewCapture(sampleScanV2(), true, 'Structure room');
  const original = useCaptureStore.getState().input!;
  const column = { category: 'structure.column', rawCategory: 'storage', width: 0.4, depth: 0.4, height: 2.6,
    position: { x: 2, y: 0, z: 2 }, rotationY: 0.2, visible: true, source: 'ROOMPLAN' as const, userCorrected: false };
  const bulkhead = { ...column, category: 'structure.bulkhead', width: 2, depth: 0.5, height: 0.3, position: { x: 2, y: 2.4, z: 2 }, rotationY: 0, colorHex: '#abcdef' };
  useCaptureStore.setState({ input: { ...original, capturedObjects: [column, bulkhead, original.capturedObjects[0]!] },
    objectEdited: [false, false, false], structureOptOut: [false, false, false],
    meta: { openings: [], objects: [
      { classification: { key: 'structure.column', ruleId: 'S3', confidence: 'low' } },
      { classification: { key: 'structure.bulkhead', ruleId: 'S2', confidence: 'high' } }, {},
    ] } });
  const screen = await renderScreen(CaptureReview);
  expect(screen.getByTestId('capture-structure-0').props.accessibilityState.checked).toBe(false);
  expect(screen.getByTestId('capture-structure-1').props.accessibilityState.checked).toBe(true);
  expect(screen.getByTestId('capture-building-parts-count').props.children).toBe('1 building part');
  await fireEvent.press(screen.getByTestId('capture-structure-0'));
  expect(useCaptureStore.getState().typeConfirmed[0]).toBe(true);
  await fireEvent.press(screen.getByTestId('capture-object-0'));
  const canvas = jest.requireMock('../rooms/FloorPlanCanvas').FloorPlanCanvas as jest.Mock;
  expect(reviewPlan(canvas)![0].highlightStructureId).toBe('s-0');
  await fireEvent.press(screen.getByTestId('capture-object-cancel'));
  await fireEvent.press(screen.getByTestId('capture-object-1'));
  expect(reviewPlan(canvas)![0].highlightCeilingAreaId).toBe('c-0');
  await fireEvent.press(screen.getByTestId('capture-object-cancel'));
  expect(screen.getByTestId('capture-building-parts-count').props.children).toBe('2 building parts');
  await fireEvent.press(screen.getByRole('button', { name: 'Raise ceiling' }));
  expect(screen.getByTestId('capture-structure-result-0').props.children).toBe('Will stay an object. Does not extend from floor to ceiling');
  await fireEvent.press(screen.getByRole('button', { name: 'Lower ceiling' }));
  await fireEvent.press(screen.getByTestId('capture-structure-0'));
  expect(screen.getByTestId('capture-building-parts-count').props.children).toBe('1 building part');
  await fireEvent.press(screen.getByTestId('capture-structure-0'));
  const beforeSave = useCaptureStore.getState().input;
  await act(async () => { useCaptureStore.setState({ saveColors: false }); });
  // Fail design creation once: POST succeeds and all review switches become locked for retry.
  (createDesign as jest.Mock).mockRejectedValueOnce(new Error('retry design'));
  await act(async () => { await expect(saveCapture()).rejects.toThrow('retry design'); });
  expect(useCaptureStore.getState().input).toBe(beforeSave);
  expect(screen.getByTestId('capture-structure-0').props.accessibilityState.disabled).toBe(true);
  expect(setSaveAsStructure(0, false)).toBe(false);
  const body = (client.POST as jest.Mock).mock.calls[0]![1].body;
  expect(Object.keys(body).sort()).toEqual(['name', 'ceilingHeight', 'floorPolygon', 'openings', 'capturedObjects', 'structures', 'ceilingAreas', 'consent', 'consentVersion'].sort());
  expect(Object.keys(body.structures[0]).sort()).toEqual(['id', 'kind', 'shape', 'x', 'z', 'width', 'depth', 'rotationY'].sort());
  expect(Object.keys(body.ceilingAreas[0]).sort()).toEqual(['id', 'x', 'z', 'width', 'depth', 'elevation'].sort());
  expect(body.structures[0].id).toBe('s-0');
  expect(body.ceilingAreas[0].id).toBe('c-0');
  // P3-2g-h A3: the bulkhead made the ceiling area stays as a hidden object (colour stripped); the column is removed.
  expect(body.capturedObjects).toHaveLength(2);
  expect(body.capturedObjects[0]).toMatchObject({ category: 'structure.bulkhead', visible: false });
  expect(body.capturedObjects[0]).not.toHaveProperty('colorHex');
  expect(body.capturedObjects[1].category).toBe(original.capturedObjects[0]!.category);
  // The summary lists the same objects as the saved room (the hidden bulkhead too), so attributes stay aligned.
  const summary = (await readCaptureSummaries('customer')).find((entry) => entry.roomId === 'room');
  expect(summary!.objects.map((object) => object.category)).toEqual(body.capturedObjects.map((object: { category: string }) => object.category));
  await act(async () => { expect(await saveCapture()).toBe('design'); });
  expect(client.POST).toHaveBeenCalledTimes(1);
});

function levelReviewInput(narrow = false) {
  const input = normalizeCapture(sampleScanV2()).input;
  return { ...input, floorPolygon: [[0, 0], [6, 0], [6, 4], [0, 4]] as [number, number][], ceilingHeight: 2.7, openings: [], capturedObjects: [
    { category: 'structure.stairs', rawCategory: 'stairs', width: 2, depth: narrow ? 0.3 : 1, height: 0.4,
      position: { x: 2, y: 0, z: narrow ? 0.15 : 0.5 }, rotationY: 0, visible: true, userCorrected: false, source: 'ROOMPLAN' as const },
    { category: 'structure.step', width: 0.5, depth: 0.2, height: 0.15,
      position: { x: 2, y: 0, z: 1.1 }, rotationY: 0, visible: true, userCorrected: false },
  ] };
}
it('platform conversion filters only its source, keeps small edge steps and strips review/DEBUG metadata', async () => {
  const input = levelReviewInput();
  (client.POST as jest.Mock).mockResolvedValueOnce({ data: { id: 'platform-room' }, response: { ok: true, status: 201 } });
  useCaptureStore.setState({ input, level: deriveLevelCandidate(input, null)!.level, name: 'Platform', consent: true, meta: { objects: [{ sourceId: 'private-id' }, {}], openings: [] } });
  await saveCapture();
  const body = (client.POST as jest.Mock).mock.calls[0]![1].body;
  expect(Object.keys(body).sort()).toEqual(['name', 'ceilingHeight', 'floorPolygon', 'openings', 'capturedObjects', 'raisedAreas', 'consent', 'consentVersion'].sort());
  expect(body.raisedAreas).toEqual([{ id: 'r-0', x: 1, z: 0, width: 2, depth: 1, elevation: 0.4 }]);
  expect(Object.keys(body.raisedAreas[0]).sort()).toEqual(['id', 'x', 'z', 'width', 'depth', 'elevation'].sort());
  expect(body.capturedObjects).toEqual([input.capturedObjects[1]]);
  expect(useCaptureStore.getState().input?.capturedObjects).toHaveLength(2);
  expect(JSON.stringify(body)).not.toContain('private-id');
  await waitFor(async () => expect((await readCaptureSummaries('customer')).find((entry) => entry.roomId === 'platform-room')?.objects).toEqual([{ category: 'structure.step' }]));
});
it('switch OFF retains stairs and the original payload keys; a narrow step defaults OFF', async () => {
  const input = levelReviewInput();
  useCaptureStore.setState({ input, name: 'Steps', level: { enabled: false, wallIndex: 0, along: 1, length: 2, depth: 1, elevation: 0.4, sourceIndex: 0 } });
  await saveCapture();
  expect((client.POST as jest.Mock).mock.calls[0]![1].body).not.toHaveProperty('raisedAreas');
  expect((client.POST as jest.Mock).mock.calls[0]![1].body.capturedObjects).toHaveLength(2);
  discardCapture();
  useCaptureStore.setState({ input: levelReviewInput(true), name: 'Narrow' });
  await saveCapture();
  expect((client.POST as jest.Mock).mock.calls[1]![1].body).not.toHaveProperty('raisedAreas');
});
it.each(['en', 'tr'])('level card and plan update live, validate headroom and lock after save (%s)', async (language) => {
  await i18n.changeLanguage(language);
  useCaptureStore.setState({ input: levelReviewInput(), level: deriveLevelCandidate(levelReviewInput(), null)!.level, name: 'Platform' });
  const screen = await renderScreen(CaptureReview);
  const { FloorPlanCanvas } = jest.requireMock('../rooms/FloorPlanCanvas');
  expect(screen.getByTestId('capture-level-enabled').props.value).toBe(true);
  expect(screen.getByText(i18n.t('capture.level.title'))).toBeTruthy();
  expect(screen.getByLabelText(i18n.t('capture.level.along'))).toBeTruthy();
  expect(reviewPlan(FloorPlanCanvas)[0].raisedAreas).toHaveLength(1);
  await fireEvent.press(screen.getByTestId('capture-level-elevation-plus'));
  expect(reviewPlan(FloorPlanCanvas)[0].raisedAreas[0].elevation).toBe(0.41);
  await fireEvent.press(screen.getByTestId('capture-level-wall-2'));
  expect(reviewPlan(FloorPlanCanvas)[0].selectedWall).toBe(2);
  await fireEvent.changeText(screen.getByTestId('capture-level-elevation'), '90');
  await fireEvent.press(screen.getByLabelText(i18n.t('capture.lowerCeiling')));
  expect(screen.getByTestId('capture-level-reason')).toHaveTextContent(i18n.t('capture.level.reasons.headroom'));
  expect(screen.getByTestId('capture-save')).toBeDisabled();
  await saveCapture();
  expect(client.POST).not.toHaveBeenCalled();
  await fireEvent.changeText(screen.getByTestId('capture-level-elevation'), '40');
  await fireEvent(screen.getByTestId('capture-level-enabled'), 'valueChange', false);
  expect(reviewPlan(FloorPlanCanvas)[0].raisedAreas).toEqual([]);
  expect(reviewPlan(FloorPlanCanvas)[0].objects).toHaveLength(2);
  await act(() => useCaptureStore.setState({ roomId: 'saved' }));
  expect(screen.getByTestId('capture-level-enabled')).toBeDisabled();
  expect(screen.getByTestId('capture-level-length').props.editable).toBe(false);
  await screen.unmount();
  await i18n.changeLanguage('en');
});
it('maps platform and building-part API geometry errors back to review', () => {
  for (const code of ['RAISED_AREA_INVALID', 'STRUCTURE_INVALID', 'CEILING_AREA_INVALID']) {
    expect(captureErrorRoute(new ApiError(400, code, 'Invalid geometry'))).toBe('geometry');
  }
});

it.each(['toggle', 'correction'] as const)('hiding the source through %s preserves the area and removes the hidden source from POST', async (action) => {
  const input = levelReviewInput();
  useCaptureStore.setState({ input, level: deriveLevelCandidate(input, null)!.level, name: 'Hidden source' });
  if (action === 'toggle') setObjectVisible(0, false);
  else applyObjectCorrection(0, { category: 'structure.stairs', visible: false });
  await saveCapture();
  const body = (client.POST as jest.Mock).mock.calls[0]![1].body;
  expect(body.raisedAreas).toHaveLength(1);
  expect(body.capturedObjects).toEqual([input.capturedObjects[1]]);
});
it('moving the platform to another wall keeps its uncovered stairs in POST', async () => {
  const input = levelReviewInput();
  useCaptureStore.setState({ input, level: deriveLevelCandidate(input, null)!.level, name: 'Moved platform' });
  updateLevel({ wallIndex: 2 });
  await saveCapture();
  const body = (client.POST as jest.Mock).mock.calls[0]![1].body;
  expect(body.raisedAreas[0]).toMatchObject({ x: 3, z: 3 });
  expect(body.capturedObjects).toEqual(input.capturedObjects);
});
it('RAISED_AREA_INVALID shows the localized toast and keeps the review open for correction', async () => {
  const input = levelReviewInput();
  useCaptureStore.setState({ input, level: deriveLevelCandidate(input, null)!.level, name: 'Rejected platform' });
  const show = jest.spyOn(toast, 'show').mockImplementation(() => {});
  (client.POST as jest.Mock).mockResolvedValueOnce({ response: { ok: false, status: 400 }, error: { code: 'RAISED_AREA_INVALID', message: 'Invalid raised area' } });
  try {
    const screen = await renderScreen(CaptureReview);
    await fireEvent.press(screen.getByTestId('capture-save'));
    await waitFor(() => expect(show).toHaveBeenCalledWith(i18n.t('capture.level.serverInvalid')));
    expect(screen.getByTestId('capture-level')).toBeTruthy();
    expect(useCaptureStore.getState().input).toBe(input);
    expect(useCaptureStore.getState().roomId).toBeNull();
    expect(router.replace).not.toHaveBeenCalled();
    expect(router.push).not.toHaveBeenCalled();
    expect(createDesign).not.toHaveBeenCalled();
  } finally { show.mockRestore(); }
});

describe('LV-3 measured floor step card', () => {
  const scanWithFloor = (floor: ReturnType<typeof floorLevels>, patch: Parameters<typeof architecture>[1] = {}) => ({ ...sampleScanV2(), architecture: architecture(floor, patch) });
  const open = async (floor: ReturnType<typeof floorLevels>, patch: Parameters<typeof architecture>[1] = {}) => {
    reviewCapture(scanWithFloor(floor, patch), true, 'Salon');
    return renderScreen(CaptureReview);
  };
  const planProps = () => reviewPlan(jest.requireMock('../rooms/FloorPlanCanvas').FloorPlanCanvas)[0];
  const body = (n = 0) => (client.POST as jest.Mock).mock.calls[n]![1].body;
  const wallStep = () => region(rectangle(3, 0, 5, 2), 0.3, { edges: [edge([3, 0], [3, 2]), edge([3, 2], [5, 2])] });

  it.each(['tr', 'en'])('a split step: plain title, plan highlight, three actions, nothing sent unanswered (%s)', async (language) => {
    await i18n.changeLanguage(language);
    try {
      const screen = await open(floorLevels([salonStep()]));
      expect(screen.getByTestId('capture-floor-title')).toHaveTextContent(i18n.t('capture.floorStep.title', { cm: 30 }));
      if (language === 'tr') expect(screen.getByTestId('capture-floor-title')).toHaveTextContent('Zeminde 30 cm yükseklik farkı bulduk');
      for (const id of ['yes', 'fix', 'remove']) expect(screen.getByTestId(`capture-floor-${id}`)).toBeTruthy();
      expect(screen.queryByTestId('capture-level')).toBeNull();
      // The plan shows the measured raised side before any tap.
      expect(planProps().raisedAreas).toHaveLength(1);
      expect(planProps().raisedAreas[0].polygon).toBeDefined();
      expect(screen.getByTestId('capture-floor-step-unanswered')).toHaveTextContent(i18n.t('capture.floorStep.unanswered', { count: 1 }));
      expect(screen.getByTestId('capture-save')).not.toBeDisabled();
      const text = JSON.stringify(screen.toJSON());
      for (const word of ['mesh', 'grid', 'confidence', 'ızgara', 'güven', 'derinlik']) expect(text.toLowerCase()).not.toContain(word);
      await fireEvent.press(screen.getByTestId('capture-save'));
      await waitFor(() => expect(client.POST).toHaveBeenCalledTimes(1));
      expect(body()).not.toHaveProperty('raisedAreas');
    } finally { await i18n.changeLanguage('en'); }
  });

  it('Doğru adds the split exactly like the editor draws it; Geri al asks again; payload keys are strict', async () => {
    const screen = await open(floorLevels([salonStep()]));
    await fireEvent.press(screen.getByTestId('capture-floor-yes'));
    expect(screen.getByTestId('capture-floor-added')).toHaveTextContent(i18n.t('capture.floorStep.added'));
    expect(screen.queryByTestId('capture-floor-step-unanswered')).toBeNull();
    await fireEvent.press(screen.getByTestId('capture-floor-undo'));
    expect(screen.getByTestId('capture-floor-yes')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('capture-floor-yes'));
    await fireEvent.press(screen.getByTestId('capture-save'));
    await waitFor(() => expect(client.POST).toHaveBeenCalledTimes(1));
    const [area] = body().raisedAreas;
    expect(Object.keys(area).sort()).toEqual(['depth', 'elevation', 'id', 'origin', 'split', 'width', 'x', 'z']);
    expect(area).toMatchObject({ id: 'r-0', x: 3, z: 0, width: 2, depth: 4, elevation: 0.3, split: { a: [3, 0], b: [3, 4], side: -1 },
      origin: { source: 'SCAN', confidence: 'HIGH', scanElevation: 0.3, analysis: 'lv2-1' } });
  });

  it('Düzelt on a split: height in 1 cm steps and the raised side; the scanned reading stays in origin', async () => {
    const screen = await open(floorLevels([salonStep()]));
    await fireEvent.press(screen.getByTestId('capture-floor-fix'));
    await fireEvent.press(screen.getByTestId('capture-floor-height-plus'));
    await fireEvent.press(screen.getByTestId('capture-floor-flip'));
    await fireEvent.press(screen.getByTestId('capture-save'));
    await waitFor(() => expect(client.POST).toHaveBeenCalledTimes(1));
    expect(body().raisedAreas[0]).toMatchObject({ x: 0, z: 0, width: 3, elevation: 0.31, split: { side: 1 }, origin: { scanElevation: 0.3 } });
  });

  it('Kaldır sends nothing and shows it was removed', async () => {
    const screen = await open(floorLevels([salonStep()]));
    await fireEvent.press(screen.getByTestId('capture-floor-remove'));
    expect(screen.getByTestId('capture-floor-removed')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('capture-save'));
    await waitFor(() => expect(client.POST).toHaveBeenCalledTimes(1));
    expect(body()).not.toHaveProperty('raisedAreas');
  });

  it('a wall-attached step goes through the M8-11 level fields and carries its origin', async () => {
    const screen = await open(floorLevels([wallStep()]));
    await fireEvent.press(screen.getByTestId('capture-floor-fix'));
    expect(screen.getByTestId('capture-level-fields')).toBeTruthy();
    expect(screen.queryByTestId('capture-level-enabled')).toBeNull();
    await fireEvent.press(screen.getByTestId('capture-level-elevation-plus'));
    await fireEvent.press(screen.getByTestId('capture-save'));
    await waitFor(() => expect(client.POST).toHaveBeenCalledTimes(1));
    expect(body().raisedAreas).toEqual([{ id: 'r-0', x: 3, z: 0, width: 2, depth: 2, elevation: 0.31,
      origin: { source: 'SCAN', confidence: 'HIGH', scanElevation: 0.3, analysis: 'lv2-1' } }]);
  });

  it('a LOW step says so and is off by default; a not drawable one is a measured line only', async () => {
    const screen = await open(floorLevels([{ ...salonStep(), confidence: 'LOW' }, region(rectangle(1, 1, 4, 3), 0.2, { holes: [rectangle(1.8, 1.5, 3.2, 2.5)] })]));
    expect(screen.getByTestId('capture-floor-low')).toHaveTextContent(i18n.t('capture.floorStep.low'));
    expect(screen.getByTestId('capture-floor-measured-1')).toHaveTextContent(i18n.t('capture.floorStep.measured', { cm: 20 }));
    await screen.unmount();
    discardCapture();
    const only = await open(floorLevels([region(rectangle(1, 1, 4, 3), 0.2, { holes: [rectangle(1.8, 1.5, 3.2, 2.5)] })]));
    expect(only.getByTestId('capture-floor-measured-0')).toBeTruthy();
    expect(only.queryByTestId('capture-floor-yes')).toBeNull();
    expect(only.queryByTestId('capture-floor-step-unanswered')).toBeNull();
  });

  it('a sunken base re-bases on Doğru (ceiling +5 cm) and Geri al restores the room exactly', async () => {
    reviewCapture(scanWithFloor(floorLevels([salonStep()], { baseOffset: -0.05 })), true, 'Salon');
    const before = useCaptureStore.getState().input!;
    expect(confirmFloorStep()).toBe(true);
    const rebased = useCaptureStore.getState().input!;
    expect(rebased.ceilingHeight).toBeCloseTo(before.ceilingHeight + 0.05, 6);
    expect(confirmFloorStep()).toBe(true);
    expect(useCaptureStore.getState().input).toBe(rebased);
    expect(undoFloorStep()).toBe(true);
    expect(useCaptureStore.getState().input!.ceilingHeight).toBe(before.ceilingHeight);
    expect(useCaptureStore.getState().input!.capturedObjects).toEqual(before.capturedObjects);
    expect(useCaptureStore.getState().floorStep).toBeNull();
    expect(confirmFloorStep()).toBe(true);
    expect(removeFloorStep()).toBe(true);
    expect(useCaptureStore.getState().input!.ceilingHeight).toBe(before.ceilingHeight);
  });

  it('Geri al without a re-base only turns the step off and keeps every later edit', () => {
    reviewCapture(scanWithFloor(floorLevels([salonStep()])), true, 'Salon');
    expect(confirmFloorStep()).toBe(true);
    expect(useCaptureStore.getState().floorStep?.before).toBeUndefined();
    useCaptureStore.setState({ input: { ...useCaptureStore.getState().input!, ceilingHeight: 2.6 } });
    removeObject(0);
    const edited = useCaptureStore.getState().input!;
    expect(undoFloorStep()).toBe(true);
    expect(useCaptureStore.getState().input).toBe(edited);
    expect(useCaptureStore.getState().floorStep).toBeNull();
    // Plain undo straight after Doğru, too.
    expect(confirmFloorStep()).toBe(true);
    expect(undoFloorStep()).toBe(true);
  });

  it('with a re-base Geri al works only while nothing changed; after an edit the card says so and the data stays', async () => {
    reviewCapture(scanWithFloor(floorLevels([salonStep()], { baseOffset: -0.05 })), true, 'Salon');
    const original = useCaptureStore.getState().input!;
    const screen = await renderScreen(CaptureReview);
    await fireEvent.press(screen.getByTestId('capture-floor-yes'));
    expect(screen.getByTestId('capture-floor-undo')).toBeTruthy();
    // remove one object, then add another of equal count: the snapshot must never come back
    await act(() => { removeObject(0); useCaptureStore.setState({ input: { ...useCaptureStore.getState().input!, capturedObjects: [...useCaptureStore.getState().input!.capturedObjects, { ...original.capturedObjects[0]! }] } }); });
    expect(screen.queryByTestId('capture-floor-undo')).toBeNull();
    expect(screen.getByTestId('capture-floor-no-undo')).toHaveTextContent(i18n.t('capture.floorStep.noUndo'));
    const edited = useCaptureStore.getState().input!;
    expect(undoFloorStep()).toBe(false);
    expect(useCaptureStore.getState().input).toBe(edited);
    expect(useCaptureStore.getState().floorStep?.status).toBe('added');
    // a ceiling edit alone also hides it
    discardCapture();
    reviewCapture(scanWithFloor(floorLevels([salonStep()], { baseOffset: -0.05 })), true, 'Salon');
    confirmFloorStep();
    useCaptureStore.setState({ input: { ...useCaptureStore.getState().input!, ceilingHeight: 2.5 } });
    expect(undoFloorStep()).toBe(false);
    expect(useCaptureStore.getState().input!.ceilingHeight).toBe(2.5);
  });

  it('a free-polygon step: card, plan preview, Doğru uploads polygon + origin without split or holes', async () => {
    const input = roomInput();
    const floor = deriveFloorCandidates(stubFloor(), input, [], 2.7);
    expect(floor.proposal).toMatchObject({ shape: 'polygon' });
    useCaptureStore.setState({ ...useCaptureStore.getState(), input, name: 'Salon', consent: true, level: null, floorStep: null, roomId: null,
      meta: { objects: input.capturedObjects.map(() => ({})), openings: [], floor }, openingEdited: [], objectEdited: input.capturedObjects.map(() => false),
      structureOptOut: input.capturedObjects.map(() => false), typeConfirmed: input.capturedObjects.map(() => false) });
    const screen = await renderScreen(CaptureReview);
    expect(screen.getByTestId('capture-floor-title')).toHaveTextContent(i18n.t('capture.floorStep.title', { cm: 29 }));
    expect(planProps()!.raisedAreas[0].polygon.length).toBeGreaterThan(3);
    await fireEvent.press(screen.getByTestId('capture-floor-fix'));
    expect(screen.getByTestId('capture-floor-polygon-note')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('capture-floor-height-plus'));
    await fireEvent.press(screen.getByTestId('capture-save'));
    await waitFor(() => expect(client.POST).toHaveBeenCalledTimes(1));
    const area = body().raisedAreas[0] as { polygon: number[][] };
    expect(Object.keys(area).sort()).toEqual(['depth', 'elevation', 'id', 'origin', 'polygon', 'width', 'x', 'z']);
    expect(area).toMatchObject({ elevation: 0.3, origin: { source: 'SCAN', scanElevation: 0.29, analysis: 'lv2-1' } });
    expect(area.polygon.every((p: number[]) => p[1]! >= 1.6 - 1e-9)).toBe(true);
  });

  it('scans without a usable architecture block render the old card and upload exactly as before', async () => {
    const plain = (scan: Parameters<typeof reviewCapture>[0]) => { discardCapture(); reviewCapture(scan, true, 'Room'); };
    plain(sampleScanV2());
    await saveCapture();
    const baseline = body(0);
    for (const unusable of [{ ...sampleScanV2(), architecture: architecture(floorLevels([salonStep()]), { alignment: { ...architecture(undefined).alignment, applied: 'none' as const } }) },
      { ...sampleScanV2(), architecture: { ...architecture(floorLevels([salonStep()])), version: 9 } as never }]) {
      plain(unusable);
      const screen = await renderScreen(CaptureReview);
      expect(screen.queryByTestId('capture-floor-step')).toBeNull();
      await screen.unmount();
      await saveCapture();
    }
    expect(body(1)).toEqual(baseline);
    expect(body(2)).toEqual(baseline);
  });
});

it('starts the detector-model sync on open and never waits for it before scanning', async () => {
  jest.spyOn(AppState, 'addEventListener').mockReturnValue({ remove: jest.fn() });
  const flaggedMe = { ...me(true, [consent]), data: { ...me(true, [consent]).data, features: ['ROOM_DETECTOR'] } };
  (useMe as jest.Mock).mockReturnValue(flaggedMe);
  const sync = jest.spyOn(detectorModel, 'syncDetectorModel').mockReturnValue(new Promise(() => {}));
  const native = jest.spyOn(captureNative, 'startCapture').mockRejectedValueOnce({ code: 'CANCELLED' });
  const screen = await renderScreen(Capture);
  expect(sync).toHaveBeenCalledWith(flaggedMe.data);
  await fireEvent.press(screen.getByTestId('capture-start'));
  await waitFor(() => expect(native).toHaveBeenCalledTimes(1));
});

it('does not sync the detector model while a capture is running (M9-1a review fix 3)', async () => {
  jest.spyOn(AppState, 'addEventListener').mockReturnValue({ remove: jest.fn() });
  const flagged = (consents = [consent]) => ({ ...me(true, consents), data: { ...me(true, consents).data, features: ['ROOM_DETECTOR'] } });
  (useMe as jest.Mock).mockReturnValue(flagged());
  const sync = jest.spyOn(detectorModel, 'syncDetectorModel').mockResolvedValue({ state: 'off' });
  let finish!: (value: CaptureScan) => void;
  jest.spyOn(captureNative, 'startCapture').mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
  const screen = await renderScreen(Capture);
  expect(sync).toHaveBeenCalledTimes(1);
  await fireEvent.press(screen.getByTestId('capture-start'));
  (useMe as jest.Mock).mockReturnValue(flagged([{ ...consent }])); // /me refreshes mid-scan
  await screen.rerender(
    <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, right: 0, bottom: 0, left: 0 } }}>
      <Capture />
    </SafeAreaProvider>,
  );
  expect(sync).toHaveBeenCalledTimes(1);
  await act(async () => { finish({ scan: sampleScanV2(), rawScan: null }); });
});

it('selects a DEBUG detector independently from the probe', async () => {
  jest.spyOn(AppState, 'addEventListener').mockReturnValue({ remove: jest.fn() });
  (useMe as jest.Mock).mockReturnValue(me(true, [consent]));
  const native = jest.spyOn(captureNative, 'startCapture').mockRejectedValueOnce({ code: 'CANCELLED' });
  const screen = await renderScreen(Capture);
  expect(screen.getByTestId('capture-detector-off').props.accessibilityState.checked).toBe(true);
  await fireEvent.press(screen.getByTestId('capture-detector-ane'));
  expect(screen.getByTestId('capture-detector-ane').props.accessibilityState.checked).toBe(true);
  await fireEvent.press(screen.getByTestId('capture-start'));
  await waitFor(() => expect(native).toHaveBeenCalledWith({ probe: 'off', detector: 'ane' }));
});

it('keeps an Android capture error in one live region without a toast or explicit speech', async () => {
  const originalOS = Platform.OS;
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });
  const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibilityWithOptions').mockImplementation(() => {});
  const show = jest.spyOn(toast, 'show').mockImplementation(() => {});
  const native = jest.spyOn(captureNative, 'startCapture').mockRejectedValueOnce({ code: 'INTERRUPTED' });
  try {
    const screen = await renderScreen(Capture);
    expect(screen.getByTestId('capture-start').props.accessibilityHint).toBe(i18n.t('capture.consentHint'));
    await fireEvent.press(screen.getByTestId('capture-consent'));
    expect(screen.getByTestId('capture-start').props.accessibilityHint).toBeUndefined();
    await fireEvent.press(screen.getByTestId('capture-start'));
    await waitFor(() => expect(screen.getByTestId('capture-error').props.children).toBe(i18n.t('capture.errors.INTERRUPTED')));
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(screen.getByTestId('capture-error').props.accessibilityLiveRegion).toBe('assertive');
    expect(show).not.toHaveBeenCalled();
    expect(announce).not.toHaveBeenCalled();
  } finally {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: originalOS });
    announce.mockRestore(); show.mockRestore(); native.mockRestore();
  }
});

it('adjusts ceiling with screen-reader actions, retaining bounds and save locks', async () => {
  reviewCapture(sampleScan(), true, 'Room');
  const screen = await renderScreen(CaptureReview);
  const adjust = async (actionName: string) => fireEvent(screen.getByRole('adjustable'), 'accessibilityAction', { nativeEvent: { actionName } });
  expect(screen.getByRole('adjustable').props.accessibilityValue).toEqual({ min: 2, max: 6, now: 2.7, text: '2.7 m' });
  await adjust('increment');
  expect(screen.getByRole('adjustable').props.accessibilityValue.now).toBe(2.8);
  await adjust('decrement');
  expect(useCaptureStore.getState().input?.ceilingHeight).toBe(2.7);
  await act(() => useCaptureStore.setState({ input: { ...useCaptureStore.getState().input!, ceilingHeight: 6 } }));
  await adjust('increment');
  expect(useCaptureStore.getState().input?.ceilingHeight).toBe(6);
  await act(() => useCaptureStore.setState({ input: { ...useCaptureStore.getState().input!, ceilingHeight: 2 } }));
  await adjust('decrement');
  expect(useCaptureStore.getState().input?.ceilingHeight).toBe(2);
  await act(() => useCaptureStore.setState({ saving: true }));
  expect(screen.getByRole('adjustable').props.accessibilityState.disabled).toBe(true);
  await adjust('increment');
  expect(useCaptureStore.getState().input?.ceilingHeight).toBe(2);
  await act(() => useCaptureStore.setState({ saving: false, roomId: 'saved-room' }));
  await adjust('increment');
  expect(useCaptureStore.getState().input?.ceilingHeight).toBe(2);
});

describe('detected suggestions (M9-1a)', () => {
  const detectedScan = () => {
    const raw = sampleScanV2();
    raw.marks = [
      { key: 'climate.radiator', anchor: 'WALL', surface: 'wall', position: [2, 0.5, 0], method: 'detector', reseated: true, origin: 'detected', size: [1, 0.5], score: 0.9, n: 4 },
      { key: 'decor.plant', anchor: 'FLOOR', surface: 'floor', position: [2.5, 0, 2], method: 'detector', reseated: true, origin: 'detected', size: [0.5, 0.8], score: 0.8, n: 3 },
    ];
    return raw;
  };
  it('saves only the added DETECTOR boxes, without ids, and leaves suggestions out of the summary', async () => {
    await AsyncStorage.clear();
    reviewCapture(detectedScan(), true, 'Detected');
    expect(acceptSuggestions([2])).toBe(true);
    await act(async () => { await saveCapture(); });
    const body = (client.POST as jest.Mock).mock.calls[0]![1].body;
    const sources = body.capturedObjects.map((object: { source: string }) => object.source);
    expect(sources).toEqual(['ROOMPLAN', 'ROOMPLAN', 'DETECTOR']);
    expect(body.capturedObjects[2]).toMatchObject({ category: 'climate.radiator', anchor: 'WALL' });
    expect(body.capturedObjects[2]).not.toHaveProperty('id');
    expect(body.capturedObjects[2]).not.toHaveProperty('rawCategory');
    expect(JSON.stringify(body)).not.toMatch(/suggested|detected|score|origin/);
    expect((await readCaptureSummaries('customer'))[0]?.objects.map((object) => object.category)).not.toContain('decor.plant');
  });
  it('excludes suggestions from the count and draws them as suggestions on the plan', async () => {
    reviewCapture(detectedScan(), true, 'Detected');
    const screen = await renderScreen(CaptureReview);
    expect(screen.getByTestId('capture-counts')).toHaveTextContent(/· 2 furniture items/);
    const canvas = jest.requireMock('../rooms/FloorPlanCanvas').FloorPlanCanvas as jest.Mock;
    const plan = canvas.mock.calls.at(-1)![0];
    expect(plan.suggestedObjectIds).toEqual(['object-2', 'object-3']);
    expect(screen.getByRole('header', { name: 'Suggested items (2)' })).toBeTruthy();
    await fireEvent.press(screen.getByTestId('capture-suggestion-add-2'));
    expect(screen.getByTestId('capture-counts')).toHaveTextContent(/· 3 furniture items/);
    expect(canvas.mock.calls.at(-1)![0].suggestedObjectIds).toEqual(['object-3']);
  });
  it('B1: tapping a suggestion toggles its box on the plan without blocking Save; focus survives other rows and clears with its own', async () => {
    reviewCapture(detectedScan(), true, 'Detected');
    const screen = await renderScreen(CaptureReview);
    const canvas = jest.requireMock('../rooms/FloorPlanCanvas').FloorPlanCanvas as jest.Mock;
    const row = (index: number) => screen.getByTestId(`capture-suggestion-text-${index}`);
    expect(row(2).props.accessibilityState.selected).toBe(false);
    expect(row(2)).toHaveTextContent(/wall/);
    expect(row(3)).toHaveTextContent(/floor/);
    await fireEvent.press(row(3));
    expect(row(3).props.accessibilityState.selected).toBe(true);
    expect(canvas.mock.calls.at(-1)![0].highlightObjectId).toBe('object-3');
    // A focused suggestion is not a selection: no editor, Save stays enabled.
    expect(screen.queryByTestId('capture-object-modal')).toBeNull();
    expect(screen.getByTestId('capture-save').props.accessibilityState.disabled).toBe(false);
    // Removing another row keeps the focus (the key, not the index, is remembered; the index shifts here).
    await fireEvent.press(screen.getByTestId('capture-suggestion-remove-2'));
    expect(canvas.mock.calls.at(-1)![0].highlightObjectId).toBe('object-2');
    expect(row(2).props.accessibilityState.selected).toBe(true);
    // Tapping again toggles it off.
    await fireEvent.press(row(2));
    expect(canvas.mock.calls.at(-1)![0].highlightObjectId).toBeUndefined();
    // Focus then removing the focused row clears it.
    await fireEvent.press(row(2));
    await fireEvent.press(screen.getByTestId('capture-suggestion-remove-2'));
    expect(canvas.mock.calls.at(-1)![0].highlightObjectId).toBeUndefined();
  });
  it('B1: no auto-scroll; a Show on plan button appears for the focused row only while the plan is out of view', async () => {
    reviewCapture(detectedScan(), true, 'Detected');
    const screen = await renderScreen(CaptureReview);
    const up = (start: ReturnType<typeof screen.getByTestId>, test: (props: Record<string, unknown>) => boolean) => {
      let node: typeof start | null = start;
      while (node && !test(node.props)) node = node.parent as typeof start | null;
      return node!;
    };
    const scroller = up(screen.getByTestId('capture-name'), (props) => typeof props.onScroll === 'function');
    const scrollTo = jest.spyOn(ScrollView.prototype, 'scrollTo' as never).mockImplementation((() => {}) as never);
    const plan = up(screen.getByTestId('capture-plan-legend', { includeHiddenElements: true }), () => true).parent!.children
      .map((child) => child as typeof scroller).find((child) => typeof child.props?.onLayout === 'function' && child.props.accessibilityElementsHidden === true)!;
    await fireEvent(scroller, 'layout', { nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 800 } } });
    await fireEvent(plan, 'layout', { nativeEvent: { layout: { x: 0, y: 100, width: 358, height: 280 } } });
    await fireEvent.press(screen.getByTestId('capture-suggestion-text-3'));
    // The plan is in view: no button, and focusing never scrolled.
    expect(screen.queryByTestId('capture-suggestion-showplan-3')).toBeNull();
    expect(scrollTo).not.toHaveBeenCalled();
    await fireEvent.scroll(scroller, { nativeEvent: { contentOffset: { x: 0, y: 1500 } } });
    expect(scrollTo).not.toHaveBeenCalled();
    // Only the focused row offers the jump; other rows do not.
    expect(screen.queryByTestId('capture-suggestion-showplan-2')).toBeNull();
    const reduce = jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(false);
    await fireEvent.press(screen.getByTestId('capture-suggestion-showplan-3'));
    await waitFor(() => expect(scrollTo).toHaveBeenCalledWith({ y: expect.any(Number), animated: true }));
    // Reduce Motion jumps without animating.
    reduce.mockResolvedValue(true);
    await fireEvent.press(screen.getByTestId('capture-suggestion-showplan-3'));
    await waitFor(() => expect(scrollTo).toHaveBeenLastCalledWith({ y: expect.any(Number), animated: false }));
    reduce.mockRestore();
    await fireEvent.scroll(scroller, { nativeEvent: { contentOffset: { x: 0, y: 0 } } });
    expect(screen.queryByTestId('capture-suggestion-showplan-3')).toBeNull();
    scrollTo.mockRestore();
  });
  it('B1: selecting an opening clears the suggestion focus, so the plan shows one highlight', async () => {
    reviewCapture(detectedScan(), true, 'Detected');
    const screen = await renderScreen(CaptureReview);
    const canvas = jest.requireMock('../rooms/FloorPlanCanvas').FloorPlanCanvas as jest.Mock;
    await fireEvent.press(screen.getByTestId('capture-suggestion-text-3'));
    expect(canvas.mock.calls.at(-1)![0].highlightObjectId).toBe('object-3');
    await fireEvent.press(screen.getByTestId('capture-opening-0'));
    // Merge with P3: a selected opening also opens the opening editor's own plan; the review plan is the one with suggestions.
    const last = canvas.mock.calls.filter(([props]) => props.suggestedObjectIds).at(-1)![0];
    expect(last.highlightObjectId).toBeUndefined();
    expect(last.highlightOpeningId).toBe('opening-0');
    expect(screen.getByTestId('capture-suggestion-text-3').props.accessibilityState.selected).toBe(false);
  });
  it('B1: the toggle states its state in role, hint, icon and word; turning it off is announced; focusing clears other selections', async () => {
    reviewCapture(detectedScan(), true, 'Detected');
    const queued = jest.spyOn(AccessibilityInfo, 'announceForAccessibilityWithOptions').mockImplementation(() => {});
    const screen = await renderScreen(CaptureReview);
    const canvas = jest.requireMock('../rooms/FloorPlanCanvas').FloorPlanCanvas as jest.Mock;
    const row = () => screen.getByTestId('capture-suggestion-text-3');
    expect(row().props.accessibilityRole).toBe('togglebutton');
    expect(row().props.accessibilityHint).toBe(i18n.t('capture.suggestions.showHint'));
    expect(row()).toHaveTextContent(/on the floor/);
    expect(screen.queryByText(i18n.t('capture.suggestions.onPlan'))).toBeNull();
    // An opening selection is replaced by the suggestion focus: one highlight only.
    await fireEvent.press(screen.getByTestId('capture-opening-0'));
    await fireEvent.press(row());
    const last = canvas.mock.calls.at(-1)![0];
    expect(last.highlightObjectId).toBe('object-3');
    expect(last.highlightOpeningId).toBeUndefined();
    expect(row().props.accessibilityHint).toBe(i18n.t('capture.suggestions.hideHint'));
    expect(screen.getByText(i18n.t('capture.suggestions.onPlan'))).toBeTruthy();
    if (Platform.OS === 'ios') {
      const item = screen.getByTestId('capture-suggestion-add-3').props.accessibilityLabel.replace(/^Add: /, '');
      await fireEvent.press(row());
      expect(queued).toHaveBeenLastCalledWith(i18n.t('capture.suggestions.hidden', { item }), { queue: true });
    }
    queued.mockRestore();
  });
  it('B1: the Show on plan button also appears when less than half of the plan is in view', async () => {
    reviewCapture(detectedScan(), true, 'Detected');
    const screen = await renderScreen(CaptureReview);
    const up = (start: ReturnType<typeof screen.getByTestId>, test: (props: Record<string, unknown>) => boolean) => {
      let node: typeof start | null = start;
      while (node && !test(node.props)) node = node.parent as typeof start | null;
      return node!;
    };
    const scroller = up(screen.getByTestId('capture-name'), (props) => typeof props.onScroll === 'function');
    const plan = up(screen.getByTestId('capture-plan-legend', { includeHiddenElements: true }), () => true).parent!.children
      .map((child) => child as typeof scroller).find((child) => typeof child.props?.onLayout === 'function' && child.props.accessibilityElementsHidden === true)!;
    await fireEvent(scroller, 'layout', { nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 800 } } });
    await fireEvent(plan, 'layout', { nativeEvent: { layout: { x: 0, y: 100, width: 358, height: 280 } } });
    await fireEvent.press(screen.getByTestId('capture-suggestion-text-3'));
    await fireEvent.scroll(scroller, { nativeEvent: { contentOffset: { x: 0, y: 200 } } });
    expect(screen.queryByTestId('capture-suggestion-showplan-3')).toBeNull();
    await fireEvent.scroll(scroller, { nativeEvent: { contentOffset: { x: 0, y: 260 } } });
    expect(screen.getByTestId('capture-suggestion-showplan-3')).toBeTruthy();
  });
  it('B1: selecting an object clears the suggestion focus; the announcement names the item', async () => {
    reviewCapture(detectedScan(), true, 'Detected');
    const queued = jest.spyOn(AccessibilityInfo, 'announceForAccessibilityWithOptions').mockImplementation(() => {});
    const screen = await renderScreen(CaptureReview);
    const canvas = jest.requireMock('../rooms/FloorPlanCanvas').FloorPlanCanvas as jest.Mock;
    await fireEvent.press(screen.getByTestId('capture-suggestion-text-3'));
    const item = screen.getByTestId('capture-suggestion-add-3').props.accessibilityLabel.replace(/^Add: /, '');
    if (Platform.OS === 'ios') expect(queued).toHaveBeenCalledWith(i18n.t('capture.suggestions.shown', { item }), { queue: true });
    await fireEvent.press(screen.getByTestId('capture-object-0'));
    expect(canvas.mock.calls.at(-1)![0].highlightObjectId).toBe('object-0');
    expect(screen.getByTestId('capture-suggestion-text-3').props.accessibilityState.selected).toBe(false);
    queued.mockRestore();
  });
  it.each([
    ['a network failure (fetch threw, wrapped as NETWORK_ERROR by unwrap)', () => Promise.reject(new TypeError('Network request failed')), 'capture.saveOffline'],
    ['an HTTP error', () => Promise.resolve({ error: { code: 'INTERNAL', message: 'Server error' }, response: { ok: false, status: 500 } }), 'common.error'],
  ])('B2: %s shows the matching toast and keeps the review state', async (_name, failure, key) => {
    reviewCapture(detectedScan(), true, 'Detected');
    const show = jest.spyOn(toast, 'show').mockImplementation(() => {});
    (client.POST as jest.Mock).mockImplementationOnce(failure);
    try {
      const screen = await renderScreen(CaptureReview);
      await fireEvent.press(screen.getByTestId('capture-save'));
      await waitFor(() => expect(show).toHaveBeenCalledWith(i18n.t(key)));
      expect(i18n.t('capture.saveOffline')).not.toBe(i18n.t('common.error'));
      expect(useCaptureStore.getState().saving).toBe(false);
      expect(useCaptureStore.getState().input).not.toBeNull();
      expect(screen.getByTestId('capture-save').props.accessibilityState.disabled).toBe(false);
      expect(router.replace).not.toHaveBeenCalled();
    } finally { show.mockRestore(); }
  });
  it('shows a plan legend only while suggestions exist, hidden from screen readers like the plan', async () => {
    reviewCapture(detectedScan(), true, 'Detected');
    const screen = await renderScreen(CaptureReview);
    const legend = screen.getByTestId('capture-plan-legend', { includeHiddenElements: true });
    expect(legend).toHaveTextContent(i18n.t('capture.suggestions.legend'));
    expect(legend.props.accessibilityElementsHidden).toBe(true);
    await fireEvent.press(screen.getByTestId('capture-suggestions-add-all'));
    expect(screen.queryByTestId('capture-plan-legend', { includeHiddenElements: true })).toBeNull();
  });
  it('keeps DETECTED_DROPPED in the stored summary but never shows it on the review screen', async () => {
    await AsyncStorage.clear();
    const raw = detectedScan();
    raw.marks!.push({ key: 'textiles.rug', anchor: 'WALL', surface: 'wall', position: [2, 1, 0], method: 'detector', reseated: true, origin: 'detected', size: [1, 1] });
    reviewCapture(raw, true, 'Detected');
    expect(useCaptureStore.getState().warnings).toContainEqual({ code: 'DETECTED_DROPPED', params: { count: 1 } });
    const screen = await renderScreen(CaptureReview);
    expect(screen.queryByText(i18n.t('capture.warnings.DETECTED_DROPPED', { count: 1 }))).toBeNull();
    expect(i18n.t('capture.warnings.DETECTED_DROPPED', { count: 1 })).toMatch(/^1 detected item could/);
    await act(async () => { await saveCapture(); });
    expect((await readCaptureSummaries('customer'))[0]?.warnings).toContainEqual({ code: 'DETECTED_DROPPED', params: { count: 1 } });
  });
});
