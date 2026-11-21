import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react-native';
import { QueryClientProvider } from '@tanstack/react-query';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { ReactNode, Ref } from 'react';
import { queryClient } from '../api/queryClient';
import { StairEditor } from '../capture/StairEditor';
import type { HomeDetail } from '../capture/homeCapture.api';
import type { PanelHandle } from '../panel/handle';
import i18n from '../i18n';

jest.mock('react-native-gesture-handler', () => jest.requireActual('../test-utils/gestureMocks').gestureHandlerMock());
jest.mock('react-native-reanimated', () => jest.requireActual('../test-utils/gestureMocks').reanimatedMock());
jest.mock('react-native-worklets', () => jest.requireActual('../test-utils/gestureMocks').workletsMock());
jest.mock('../capabilities', () => ({ capabilityClass: 'A' }));
jest.mock('../api/client', () => ({ client: { GET: jest.fn(), PATCH: jest.fn(), POST: jest.fn(), DELETE: jest.fn() }, useMe: jest.fn() }));
jest.mock('../ui/Toast', () => ({ ...jest.requireActual('../ui/Toast'), toast: { show: jest.fn() } }));
const mockLayout = { pinned: true };
jest.mock('../rooms/pinnedPlan', () => ({ usePinnedPlan: () => ({ pinned: mockLayout.pinned, showPanel: mockLayout.pinned, maxWidth: 400 }) }));
const mockSend = jest.fn();
const mockWeb: { props: Record<string, unknown> | null; mounts: number; throws?: boolean } = { props: null, mounts: 0 };
jest.mock('../panel/PanelWebView', () => {
  const React = jest.requireActual('react');
  return {
    PanelWebView: (props: { handleRef?: Ref<PanelHandle> }) => {
      mockWeb.props = props as Record<string, unknown>;
      React.useEffect(() => { mockWeb.mounts += 1; }, []);
      if (mockWeb.throws) throw new Error('webview boom');
      React.useImperativeHandle(props.handleRef, () => ({ sendToPage: mockSend }), []);
      return null;
    },
  };
});

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={queryClient}><SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, bottom: 0, left: 0, right: 0 } }}>{children}</SafeAreaProvider></QueryClientProvider>;
}
const square = [[0, 0], [6, 0], [6, 6], [0, 6]];
const space = (id: string, levelId: string) => ({
  id, levelId, kind: 'ROOM', roomType: null, elevation: 0, rotationY: 0, x: 0, z: 0, placed: true,
  room: { id: `r-${id}`, name: id, invalid: false, ceilingHeight: 2.6, floorPolygon: square, openings: [], structures: [], structureOpenings: [] },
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
const press = (screen: Screen, id: string) => fireEvent.press(screen.getByTestId(id));
/** The draft messages only: the editor also sends `homeStair/view` (P3-6h), which has its own tests below. */
const drafts = () => mockSend.mock.calls.map((c) => c[0] as { type: string; rev: number; params: Record<string, unknown> }).filter((m) => m.type === 'homeStair/draft');
const views = () => mockSend.mock.calls.map((c) => c[0] as { type: string; levelId: string | null; mode: string; focus: string }).filter((m) => m.type === 'homeStair/view');
const tick = async (ms: number) => { await act(async () => { jest.advanceTimersByTime(ms); }); };

beforeEach(async () => {
  await AsyncStorage.clear(); queryClient.clear(); jest.clearAllMocks();
  mockLayout.pinned = true; mockWeb.props = null; mockWeb.mounts = 0; mockWeb.throws = false;
  await i18n.changeLanguage('tr');
});
afterEach(async () => { await cleanup(); jest.useRealTimers(); queryClient.clear(); });

describe('P3-6g 3B preview', () => {
  it('mounts the WebView lazily on the first 3B tap and keeps it mounted when switching back to Plan', async () => {
    const screen = await open();
    expect(screen.queryByTestId('stair-3d', { includeHiddenElements: true })).toBeNull();
    await press(screen, 'stair-preview-3d');
    await waitFor(() => expect(mockWeb.mounts).toBe(1));
    expect(mockWeb.props).toMatchObject({ bare: true, prefix: '/embed/home/h1', path: '/embed/home/h1?editor=1' });
    expect(screen.getByTestId('stair-preview-3d').props.accessibilityState.checked).toBe(true);
    expect(screen.queryByTestId('stair-plan-view')).toBeNull();
    await press(screen, 'stair-preview-plan');
    expect(screen.getByTestId('stair-plan-view')).toBeTruthy();
    expect(screen.getByTestId('stair-3d', { includeHiddenElements: true })).toBeTruthy();
    await press(screen, 'stair-preview-3d');
    expect(mockWeb.mounts).toBe(1);
  });

  it('landscape keeps Plan: no switch and no WebView', async () => {
    mockLayout.pinned = false;
    const screen = await open();
    expect(screen.queryByTestId('stair-preview-switch')).toBeNull();
    expect(screen.queryByTestId('stair-3d', { includeHiddenElements: true })).toBeNull();
    expect(screen.getByTestId('stair-plan-view')).toBeTruthy();
  });

  it('sends only the latest draft, 150 ms after the last change, with the agreed payload', async () => {
    jest.useFakeTimers();
    const screen = await open();
    await press(screen, 'stair-preview-3d');
    await waitFor(() => expect(mockWeb.mounts).toBe(1));
    await tick(149);
    expect(drafts()).toHaveLength(0);
    await tick(1);
    expect(drafts()).toHaveLength(1);
    const first = drafts()[0]!;
    expect(first).toMatchObject({ type: 'homeStair/draft', rev: 1, connectionId: 'cs1', spaceAId: 's-a', spaceBId: 's-b' });
    expect(first.params.riserCount).toBe(16);
    mockSend.mockClear();
    await press(screen, 'stair-riserCount-inc');
    await tick(100);
    await press(screen, 'stair-riserCount-inc');
    await tick(149);
    expect(mockSend).not.toHaveBeenCalled();
    await tick(1);
    expect(drafts()).toHaveLength(1);
    expect(mockSend).toHaveBeenCalledTimes(1); // editing the stair never re-sends the view
    expect(drafts()[0]).toMatchObject({ rev: 2, params: { riserCount: 18 } });
  });

  it('resends the latest draft when the page reports ready, and shows the tick only for the latest acknowledged revision', async () => {
    jest.useFakeTimers();
    const screen = await open();
    await press(screen, 'stair-preview-3d');
    await waitFor(() => expect(mockWeb.mounts).toBe(1));
    await tick(150);
    mockSend.mockClear();
    await act(async () => { (mockWeb.props!.onReady as () => void)(); });
    expect(drafts()).toHaveLength(1);
    expect(drafts()[0]).toMatchObject({ type: 'homeStair/draft', rev: 2 });
    expect(screen.queryByTestId('stair-draft-tick')).toBeNull();
    await act(async () => { (mockWeb.props!.onDraftApplied as (r: number) => void)(1); });
    expect(screen.queryByTestId('stair-draft-tick')).toBeNull();
    await act(async () => { (mockWeb.props!.onDraftApplied as (r: number) => void)(2); });
    expect(screen.getByTestId('stair-draft-tick')).toBeTruthy();
    expect(screen.getByText(/Güncellendi/)).toBeTruthy();
  });
});

describe('P3-6g review fixes: send gating, tick reset, error boundary', () => {
  it('sends nothing while Plan is active and sends the latest draft once on switching to 3B', async () => {
    jest.useFakeTimers();
    const screen = await open();
    await press(screen, 'stair-preview-3d');
    await waitFor(() => expect(mockWeb.mounts).toBe(1));
    await tick(150);
    expect(drafts()).toHaveLength(1);
    await press(screen, 'stair-preview-plan');
    mockSend.mockClear();
    await press(screen, 'stair-riserCount-inc');
    await press(screen, 'stair-riserCount-inc');
    await tick(1000);
    expect(mockSend).not.toHaveBeenCalled();
    await press(screen, 'stair-preview-3d');
    await tick(150);
    expect(drafts()).toHaveLength(1);
    expect(drafts()[0]).toMatchObject({ type: 'homeStair/draft', params: { riserCount: 18 } });
    expect(views()).toHaveLength(1); // the view goes out once on switching back to 3B
  });

  it('the tick resets when the page is not ready (reload or remount)', async () => {
    jest.useFakeTimers();
    const screen = await open();
    await press(screen, 'stair-preview-3d');
    await waitFor(() => expect(mockWeb.mounts).toBe(1));
    await tick(150);
    await act(async () => { (mockWeb.props!.onDraftApplied as (r: number) => void)(1); });
    expect(screen.getByTestId('stair-draft-tick')).toBeTruthy();
    await act(async () => { (mockWeb.props!.onNotReady as () => void)(); });
    expect(screen.queryByTestId('stair-draft-tick')).toBeNull();
  });

  it('a failing WebView shows a quiet fallback instead of crashing the editor', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    mockWeb.throws = true;
    const screen = await open();
    await press(screen, 'stair-preview-3d');
    await waitFor(() => expect(screen.getByTestId('stair-3d-failed', { includeHiddenElements: true })).toBeTruthy());
    expect(screen.getByText(i18n.t('homes.stairs.editor.previewFailed'), { includeHiddenElements: true })).toBeTruthy();
    expect(screen.getByTestId('stair-editor')).toBeTruthy();
  });

  it('a failed preview retries on the next switch to 3B', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    mockWeb.throws = true;
    const screen = await open();
    await press(screen, 'stair-preview-3d');
    await waitFor(() => expect(screen.getByTestId('stair-3d-failed', { includeHiddenElements: true })).toBeTruthy());
    mockWeb.throws = false;
    await press(screen, 'stair-preview-plan');
    await press(screen, 'stair-preview-3d');
    await waitFor(() => expect(mockWeb.mounts).toBe(1));
    expect(screen.queryByTestId('stair-3d-failed', { includeHiddenElements: true })).toBeNull();
  });

  it('the tick stays hidden until the page replies, even after a draft was sent', async () => {
    jest.useFakeTimers();
    const screen = await open();
    await press(screen, 'stair-preview-3d');
    await waitFor(() => expect(mockWeb.mounts).toBe(1));
    await tick(150);
    expect(drafts()).toHaveLength(1);
    expect(screen.queryByTestId('stair-draft-tick')).toBeNull();
    await act(async () => { (mockWeb.props!.onDraftApplied as (r: number) => void)(1); });
    expect(screen.getByTestId('stair-draft-tick')).toBeTruthy();
  });

  it('the help text is a polite live region', async () => {
    const screen = await open();
    await press(screen, 'stair-help-riserCount');
    expect(screen.getByTestId('stair-help-text-riserCount').props.accessibilityLiveRegion).toBe('polite');
  });

  it('the 3B draft carries the radial params of a spiral stair', async () => {
    jest.useFakeTimers();
    const screen = await open();
    await press(screen, 'stair-type-SPIRAL');
    await press(screen, 'stair-preview-3d');
    await waitFor(() => expect(mockWeb.mounts).toBe(1));
    await tick(150);
    expect(drafts().at(-1)).toMatchObject({
      type: 'homeStair/draft', connectionId: 'cs1',
      params: { version: 3, type: 'SPIRAL', radial: { outerRadius: 0.8, innerRadius: 0.06, totalAngle: 360, rotation: 'CCW' } },
    });
    mockSend.mockClear();
    await press(screen, 'stair-outerDiameter-inc');
    await tick(150);
    expect((drafts().at(-1)!.params as { radial: { outerRadius: number } }).radial.outerRadius).toBeCloseTo(0.825, 5);
  });
});

describe('P3-6g cards, help and examples', () => {
  it('type cards are radios of at least 44 pt that dispatch', async () => {
    const screen = await open();
    const card = screen.getByTestId('stair-type-L');
    expect(card.props.accessibilityRole).toBe('radio');
    expect(card.props.accessibilityState.checked).toBe(false);
    expect(card.props.accessibilityHint).toBeTruthy();
    expect(screen.getAllByTestId('drawing-L', { includeHiddenElements: true })[0]).toBeTruthy();
    await press(screen, 'stair-type-L');
    expect(screen.getByTestId('stair-type-L').props.accessibilityState.checked).toBe(true);
    expect(screen.getByTestId('stair-type-U').props.accessibilityState.checked).toBe(false);
  });

  it('"?" shows and hides one sentence of help', async () => {
    const screen = await open();
    expect(screen.queryByTestId('stair-help-text-riserCount')).toBeNull();
    await press(screen, 'stair-help-riserCount');
    expect(screen.getByTestId('stair-help-text-riserCount').props.children).toBe(i18n.t('homes.stairs.editor.help.riserCount'));
    expect(screen.getByTestId('stair-help-riserCount').props.accessibilityState.expanded).toBe(true);
    await press(screen, 'stair-help-riserCount');
    expect(screen.queryByTestId('stair-help-text-riserCount')).toBeNull();
  });

  it('a ready example applies in one tap, is announced, and Geri al restores the draft', async () => {
    const screen = await open();
    expect(screen.getByTestId('stair-undo').props.accessibilityState.disabled).toBe(true);
    expect(screen.getByTestId('stair-preset-spiral-pole').props.accessibilityState.disabled).toBe(false);
    await press(screen, 'stair-preset-l-landing-glass');
    expect(screen.getByTestId('stair-type-L').props.accessibilityState.checked).toBe(true);
    expect(screen.getByTestId('stair-announce').props.children).toBe(i18n.t('homes.stairs.editor.presetApplied', { name: i18n.t('homes.stairs.editor.preset.l-landing-glass.name') }));
    await press(screen, 'stair-undo');
    expect(screen.getByTestId('stair-type-U').props.accessibilityState.checked).toBe(true);
    expect(screen.getByTestId('stair-announce').props.children).toBe(i18n.t('homes.stairs.editor.undone'));
    expect(screen.getByTestId('stair-undo').props.accessibilityState.disabled).toBe(true);
  });
});

it('shows the no-fit explanation for an impossible hall', async () => {
  const tiny = { ...home, spaces: home.spaces.map((s) => s.id === 's-a' ? { ...s, room: { ...s.room!, floorPolygon: [[0, 0], [0.2, 0], [0.2, 0.2], [0, 0.2]] } } : s) } as HomeDetail;
  const screen = await render(<StairEditor home={tiny} connectionId="cs1" onClose={jest.fn()} />, { wrapper });
  await press(screen, 'stair-fit');
  expect(screen.getByTestId('stair-fit-failed')).toHaveTextContent('Bu ölçülerle alana sığmadı; ölçüleri ve duvarları kontrol edin.');
});

describe('E22d solid conflicts', () => {
  // the 3B fixture's U stair turns left from z = 1 and would leave the 6 x 6 m room; here it starts at z = 3
  const inside = () => { const h = JSON.parse(JSON.stringify(home)) as { connections: { params: { origin: number[] } }[] }; h.connections[0]!.params.origin = [1, 3]; return h as unknown as HomeDetail; };
  it('a column through the stair is a visible error naming the room, and Save is off', async () => {
    const blocked = inside() as unknown as { spaces: { id: string; room: { structures: unknown[] } }[] };
    blocked.spaces[0]!.room.structures = [{ id: 'col', kind: 'COLUMN', shape: 'RECT', x: 2, z: 3, width: 0.4, depth: 0.4, rotationY: 0 }];
    const screen = await render(<StairEditor home={blocked as unknown as HomeDetail} connectionId="cs1" onClose={jest.fn()} />, { wrapper });
    expect(screen.getByTestId('stair-issue-STAIR_SOLID_CONFLICT')).toBeTruthy();
    expect(screen.getByTestId('stair-save').props.accessibilityState?.disabled).toBe(true);
  });
  it('a stair well inside its room has no solid issue', async () => {
    const screen = await render(<StairEditor home={inside()} connectionId="cs1" onClose={jest.fn()} />, { wrapper });
    expect(screen.queryByTestId('stair-issue-STAIR_SOLID_CONFLICT')).toBeNull();
    expect(screen.queryByTestId('stair-issue-STAIR_GEOMETRY_UNRESOLVED')).toBeNull();
  });
});
