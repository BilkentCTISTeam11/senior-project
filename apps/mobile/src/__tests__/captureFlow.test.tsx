import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { ApiError } from '@keyif/api-client';
import { router, useLocalSearchParams } from 'expo-router';
import NewRoom from '../app/rooms/new';
import Capture from '../app/rooms/capture';
import CaptureReview from '../app/rooms/capture-review';
import Settings from '../app/settings/index';
import { useMe, client } from '../api/client';
import { useSession } from '../auth/session';
import * as captureNative from '../capture/capture';
import { CaptureNormalizationError } from '../capture/types';
import type { CaptureScan } from '../capture/capture';
import * as rawScans from '../capture/rawScans';
import { Button, toast } from '../ui';
import { startCapture } from '../capture/capture';
import { createCaptureRoom, withdrawCaptureConsent } from '../capture/capture.api';
import { captureEntry, hasCaptureConsent, saveCapture } from '../capture/flow';
import { discardCapture, reviewCapture, setObjectVisible, useCaptureStore } from '../capture/store';
import { normalizeCapture } from '../capture/normalizeCapture';
import { sampleScan, sampleScanV2 } from '../capture/sample';
import { createDesign } from '../rooms/rooms.api';
import { queryClient } from '../api/queryClient';
import { AccessibilityInfo, AppState, Platform, Share, type AppStateStatus } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as summaryStorage from '../capture/summaryStorage';
import { captureSummaryKey, readCaptureSummaries } from '../capture/summaryStorage';
import i18n from '../i18n';
import { guidanceScan } from '../capture/__fixtures__/scanGuidance';
import { scanHints } from '../capture/scanHints';
import { MAX_FONT_SCALE } from '../ui/fontScale';
import { hintThresholds } from '../capture/hintThresholds';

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
  consents: { type: string; grantedAt: string; withdrawnAt: string | null }[] = [],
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
const consent = { type: 'CAPTURE', grantedAt: '2026-10-08', withdrawnAt: null };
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
  expect(hasCaptureConsent([consent])).toBe(true);
  expect(hasCaptureConsent([{ ...consent, withdrawnAt: 'now' }])).toBe(false);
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
  'shares v%s as a file URL in production without keeping the raw result in state',
  async (version) => {
    const runtime = globalThis as typeof globalThis & { __DEV__: boolean };
    const previous = runtime.__DEV__;
    runtime.__DEV__ = false;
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
      runtime.__DEV__ = previous;
      lookup.mockRestore();
      share.mockRestore();
    }
  },
);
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
    await fireEvent.press(screen.getByTestId('capture-object-0'));
    await fireEvent.press(screen.getByRole('button', { name: 'Raise ceiling' }));
    await fireEvent.changeText(screen.getByTestId('capture-name'), 'My scan');
    expect(useCaptureStore.getState().input?.capturedObjects[0]).toMatchObject({
      visible: false,
      userCorrected: true,
    });
    expect(useCaptureStore.getState().input?.ceilingHeight).toBe(2.8);
    const canvas = jest.requireMock('../rooms/FloorPlanCanvas').FloorPlanCanvas as jest.Mock;
    expect(canvas.mock.calls.at(-1)![0].objects[0].visible).toBe(false);
    await fireEvent.press(screen.getByTestId('capture-save'));
    await waitFor(() =>
      expect(router.replace).toHaveBeenCalledWith(
        '/editor/design?place=11111111-1111-4111-8111-111111111111',
      ),
    );
    expect(client.POST).toHaveBeenCalledWith('/api/v1/rooms/capture', {
      body: expect.objectContaining({ name: 'My scan', consent: true, ceilingHeight: 2.8 }),
    });
    const body = (client.POST as jest.Mock).mock.calls[0]![1].body;
    expect(Object.keys(body).sort()).toEqual([
      'capturedObjects',
      'ceilingHeight',
      'consent',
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
it('design quota redirects to plans, retains room id and retries without a duplicate POST', async () => {
  reviewCapture(sampleScan(), true, 'Kept');
  (createDesign as jest.Mock).mockRejectedValueOnce(new ApiError(403, 'QUOTA_EXCEEDED', 'quota'));
  const screen = await renderScreen(CaptureReview);
  await fireEvent.press(screen.getByTestId('capture-save'));
  await waitFor(() => expect(router.push).toHaveBeenCalledWith('/plans?reason=quota'));
  expect(useCaptureStore.getState().roomId).toBe('room');
  expect(screen.getByTestId('capture-name').props.editable).toBe(false);
  await fireEvent.press(screen.getByTestId('capture-save'));
  await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/editor/design'));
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
  await fireEvent.press(screen.getByRole('button', { name: 'Room scan consent, Withdraw' }));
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
  await createCaptureRoom({ ...input, name: 'Normalized', consent: true });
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
  await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/editor/design'));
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
    expect(screen.getByRole('checkbox', { name: i18n.t('capture.objectVisible', { category: i18n.t('capture.categories.cabinet'), index: 1 }) })).toBeTruthy();
    await fireEvent.press(screen.getByTestId('capture-object-0'));
    await fireEvent.press(screen.getByRole('button', { name: i18n.t('capture.lowerCeiling') }));
    expect(useCaptureStore.getState().hints).toBe(hints);
    expect(screen.getByTestId('capture-hints')).toBeTruthy();
    expect(screen.getByTestId('capture-save').props.accessibilityState.disabled).toBe(false);
    await fireEvent.press(screen.getByTestId('capture-save'));
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/editor/design'));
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
  expect(screen.getByRole('checkbox', { name: 'Show L-shaped sofa 1' })).toBeTruthy();
  expect(screen.getByRole('checkbox', { name: 'Show future furniture 2' })).toBeTruthy();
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
