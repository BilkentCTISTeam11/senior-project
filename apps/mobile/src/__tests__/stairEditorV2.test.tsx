import { cleanup, fireEvent, render, waitFor, within } from '@testing-library/react-native';
import { QueryClientProvider } from '@tanstack/react-query';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { ReactNode } from 'react';
import type { StairWarningCode } from '@keyif/scene-engine';
import { ApiError } from '@keyif/api-client';
import { client } from '../api/client';
import { queryClient } from '../api/queryClient';
import { StairEditor } from '../capture/StairEditor';
import { stairWriteError, type HomeDetail } from '../capture/homeCapture.api';
import { HomeFloorPlan } from '../rooms/HomeFloorPlan';
import i18n from '../i18n';
import en from '../i18n/locales/en.json';
import tr from '../i18n/locales/tr.json';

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
  room: { id: `r-${id}`, name: id, invalid: false, floorPolygon: square, openings: [], structures: [], structureOpenings: [], hasCapturedStairs: true },
});
const uParams = { version: 1, type: 'U', origin: [1, 2], direction: 0, width: 0.9, riserCount: 16, treadDepth: 0.27, turn: 'LEFT', flightSplit: 8, landingDepth: 0.9, flightGap: 0.3 };
const homeWith = (params: unknown) => ({
  id: 'h1', name: 'Flat', customName: null, createdAt: '2026-11-08T10:00:00Z', updatedAt: '2026-11-08T10:00:00Z',
  levels: [{ id: 'l1', name: 'Ground', elevation: 0, sortOrder: 0 }, { id: 'l2', name: 'Upstairs', elevation: 2.8, sortOrder: 1 }],
  spaces: [space('s-a', 'l1'), space('s-b', 'l2')],
  connections: [{ id: 'cs1', kind: 'STAIR', openingAId: null, openingBId: null, params, source: 'USER', spaceAId: 's-a', spaceBId: 's-b', stale: false }],
}) as unknown as HomeDetail;
const open = (params: unknown) => render(<StairEditor home={homeWith(params)} connectionId="cs1" onClose={jest.fn()} />, { wrapper });
const press = (screen: Awaited<ReturnType<typeof open>>, id: string) => fireEvent.press(screen.getByTestId(id));
const flip = (el: Parameters<typeof fireEvent>[0], value: boolean) => fireEvent(el, 'change', { nativeEvent: { value } });
const saved = () => (jest.mocked(client.PATCH).mock.calls.at(-1) as unknown as [string, { body: { params: Record<string, unknown> } }])[1].body.params;

beforeEach(async () => {
  await AsyncStorage.clear(); queryClient.clear(); jest.clearAllMocks();
  await i18n.changeLanguage('en');
  (client.PATCH as jest.Mock).mockResolvedValue({ data: {}, response: { ok: true, status: 200 } });
});
afterEach(async () => { await cleanup(); queryClient.clear(); });

describe('stair editor v2 sections', () => {
  it('Merdiven: landing/winders radio, winder count and flight gap dispatch; inner radius only on L', async () => {
    const screen = await open(uParams);
    expect(screen.queryByTestId('stair-winderCount-value')).toBeNull();
    await press(screen, 'stair-landing-WINDERS');
    expect(screen.getByTestId('stair-winderCount-value').props.accessibilityValue.text).toBe('2');
    await press(screen, 'stair-winderCount-inc');
    expect(screen.getByTestId('stair-winderCount-value').props.accessibilityValue.text).toBe('3');
    expect(screen.queryByTestId('stair-innerRadius-value')).toBeNull();
    await press(screen, 'stair-flightGap-inc');
    expect(screen.getByTestId('stair-flightGap-value').props.accessibilityValue.text).toBe('35 cm');
    await press(screen, 'stair-save');
    await waitFor(() => expect(client.PATCH).toHaveBeenCalled());
    expect(saved().landing).toMatchObject({ kind: 'WINDERS', winderCount: 3 });
    expect(saved().version).toBe(2);
  });
  it('Merdiven: L shows inner radius with winders; STRAIGHT shows no Merdiven/Göz', async () => {
    const screen = await open({ ...uParams, type: 'L', flightGap: undefined, landing: { kind: 'WINDERS' }, version: 2 });
    expect(screen.getByTestId('stair-innerRadius-value').props.accessibilityValue.text).toBe('15 cm');
    expect(screen.queryByTestId('stair-flightGap-value')).toBeNull();
    expect(screen.queryByTestId('stair-section-goz')).toBeNull();
    await cleanup();
    const straight = await open({ version: 1, type: 'STRAIGHT', origin: [1, 1], direction: 0, width: 0.9, riserCount: 16, treadDepth: 0.27 });
    expect(straight.queryByTestId('stair-section-merdiven')).toBeNull();
    expect(straight.queryByTestId('stair-section-goz')).toBeNull();
    expect(straight.getByTestId('stair-section-korkuluk')).toBeTruthy();
  });
  it('Göz: mode visibility rules and dispatches', async () => {
    const screen = await open(uParams);
    expect(screen.queryByTestId('stair-column-size-value')).toBeNull();
    await press(screen, 'stair-well-mode-COLUMN');
    expect(screen.getByTestId('stair-column-size-value').props.accessibilityValue.text).toBe('20 cm');
    await press(screen, 'stair-column-shape-ROUND');
    await press(screen, 'stair-column-size-dec');
    expect(screen.getByTestId('stair-column-size-value').props.accessibilityValue.text).toBe('19 cm');
    expect(screen.queryByTestId('stair-infill-height-value')).toBeNull();
    await press(screen, 'stair-well-mode-LOW_WALL');
    expect(screen.queryByTestId('stair-column-size-value')).toBeNull();
    expect(screen.getByTestId('stair-infill-height-value').props.accessibilityValue.text).toBe('90 cm');
    await press(screen, 'stair-well-mode-FULL');
    expect(screen.queryByTestId('stair-infill-height-value')).toBeNull();
    await press(screen, 'stair-well-mode-LOW_WALL');
    await flip(screen.getByTestId('stair-infill-handrail'), false);
    await press(screen, 'stair-save');
    await waitFor(() => expect(client.PATCH).toHaveBeenCalled());
    expect(saved().well).toEqual({ mode: 'INFILL', infill: { kind: 'LOW_WALL', height: 0.9, handrailOnTop: false } });
  });
  it('Göz is disabled without a flight gap', async () => {
    const screen = await open({ ...uParams, flightGap: 0 });
    expect(screen.getByTestId('stair-well-needs-gap')).toBeTruthy();
    expect(screen.getByTestId('stair-well-mode-COLUMN').props.accessibilityState.disabled).toBe(true);
  });
  it('Kolon is disabled with a hint when the gap is under 11 cm, unless already a column', async () => {
    const screen = await open({ ...uParams, flightGap: 0.1 });
    const col = screen.getByTestId('stair-well-mode-COLUMN');
    expect(col.props.accessibilityState.disabled).toBe(true);
    expect(col.props.accessibilityHint).toBe('Increase the gap between flights to add a column (at least 11 cm).');
    await cleanup();
    const ok = await open({ ...uParams, flightGap: 0.11 });
    expect(ok.getByTestId('stair-well-mode-COLUMN').props.accessibilityState.disabled).toBeFalsy();
  });
  it('the handrail-on-top switch shows only for LOW_WALL', async () => {
    const screen = await open(uParams);
    await press(screen, 'stair-well-mode-LOW_WALL');
    expect(screen.getByTestId('stair-infill-handrail')).toBeTruthy();
    // As on the web: the control lives in the Korkuluk section (after Wall handrail) with the hint, not in Göz.
    expect(within(screen.getByTestId('stair-section-korkuluk')).getByTestId('stair-infill-handrail')).toBeTruthy();
    expect(within(screen.getByTestId('stair-section-goz')).queryByTestId('stair-infill-handrail')).toBeNull();
    expect(screen.getByTestId('stair-infill-handrail-hint')).toHaveTextContent(/^Separate from the wall handrail/);
    await press(screen, 'stair-well-mode-FULL');
    expect(screen.queryByTestId('stair-infill-handrail')).toBeNull();
    expect(screen.queryByTestId('stair-infill-handrail-hint')).toBeNull();
  });
  it('Korkuluk: per-side type, height/spacing only when not NONE, edge height, wall handrail, newels, guard', async () => {
    const screen = await open(uParams);
    expect(screen.queryByTestId('stair-rail-inner-height-value')).toBeNull();
    await press(screen, 'stair-rail-inner-kind-BALUSTER');
    expect(screen.getByTestId('stair-rail-inner-height-value').props.accessibilityValue.text).toBe('90 cm');
    await press(screen, 'stair-rail-inner-height-inc');
    await press(screen, 'stair-rail-inner-spacing-dec');
    await press(screen, 'stair-rail-outer-kind-GLASS');
    await press(screen, 'stair-edge-height-inc');
    await press(screen, 'stair-wall-handrail-BOTH');
    expect(screen.queryByTestId('stair-newel-finial-BALL')).toBeNull();
    await press(screen, 'stair-newel-at-START_TURNS');
    await press(screen, 'stair-newel-finial-BALL');
    await flip(screen.getByTestId('stair-stairwell-guard'), false);
    await press(screen, 'stair-save');
    await waitFor(() => expect(client.PATCH).toHaveBeenCalled());
    expect(saved().railings).toEqual({
      inner: { kind: 'BALUSTER', height: 0.95, spacing: 0.11 }, outer: { kind: 'GLASS', height: 0.9, spacing: 0.12 },
      edgeHeight: 1.15, wallHandrail: 'BOTH', newel: { at: 'START_TURNS', finial: 'BALL' }, stairwellGuard: false,
    });
  });
});

describe('stair editor read-only and compliance', () => {
  it('NEWER_VERSION shows the banner and disables every control', async () => {
    const screen = await open({ ...uParams, version: 4 });
    expect(screen.getByTestId('stair-readonly-text').props.children).toBe('This staircase was edited in a newer version; update the app. It is view-only for now.');
    expect(screen.queryByTestId('stair-replace-defaults')).toBeNull();
    expect(screen.getByTestId('stair-width-inc').props.accessibilityState.disabled).toBe(true);
    expect(screen.getByTestId('stair-type-L').props.accessibilityState.disabled).toBe(true);
    expect(screen.getByTestId('stair-save').props.accessibilityState.disabled).toBe(true);
    // the v2 sections are hidden, not shown with placeholder values
    for (const id of ['stair-section-merdiven', 'stair-section-goz', 'stair-section-korkuluk', 'stair-section-yonetmelik']) expect(screen.queryByTestId(id)).toBeNull();
  });
  it('INVALID offers "Replace with defaults", which makes it editable', async () => {
    const screen = await open({ version: 2, type: 'U' });
    expect(screen.getByTestId('stair-readonly-text').props.children).toContain('could not be read');
    expect(screen.queryByTestId('stair-section-korkuluk')).toBeNull();
    await press(screen, 'stair-replace-defaults');
    expect(screen.queryByTestId('stair-readonly-banner')).toBeNull();
    expect(screen.getByTestId('stair-section-korkuluk')).toBeTruthy();
    expect(screen.getByTestId('stair-width-inc').props.accessibilityState.disabled).toBeFalsy();
  });
  it('Yönetmelik is collapsed; opening lists the items; the lift toggle changes the riser limit', async () => {
    const screen = await open(uParams);
    expect(screen.queryByTestId('stair-compliance-RISER_MAX')).toBeNull();
    await press(screen, 'stair-compliance-toggle');
    expect(screen.getByTestId('stair-compliance-RISER_MAX-status').props.children).toBe('Non-compliant'); // 2.8 m / 16 = 17.5 cm > 16
    expect(screen.getByTestId('stair-compliance-RISER_MAX-limit').props.children).toContain('16 cm');
    expect(screen.getAllByTestId(/^stair-compliance-[A-Z_]+$/).length).toBeGreaterThanOrEqual(8);
    expect(screen.getByTestId('stair-compliance-note').props.children).toBe('This is a guide only; verify against the regulation text.');
    await flip(screen.getByTestId('stair-has-lift'), true);
    expect(screen.getByTestId('stair-compliance-RISER_MAX-status').props.children).toBe('Compliant'); // 17.5 cm <= 18 cm with a lift
    expect(screen.getByTestId('stair-compliance-RISER_MAX-limit').props.children).toContain('18 cm');
  });
  it('Turkish texts for the sections and the note', async () => {
    await i18n.changeLanguage('tr');
    const screen = await open(uParams);
    expect(screen.getByText('Balansman')).toBeTruthy();
    await press(screen, 'stair-compliance-toggle');
    expect(screen.getByText('Asansör var')).toBeTruthy();
    expect(screen.getByTestId('stair-compliance-note').props.children).toBe('Rehber niteliğindedir; yönetmelik metninden doğrulayın.');
    expect(screen.getByTestId('stair-compliance-RISER_MAX-status').props.children).toBe('Uyumsuz');
  });
});

describe('texts and errors', () => {
  const codes: Record<StairWarningCode, true> = {
    RISER_HIGH: true, RISER_LOW: true, TREAD_SHORT: true, BLONDEL: true, WIDTH_NARROW: true, RISER_UNEVEN: true, RISER_COUNT: true, RISE_INVALID: true,
    WINDER_NARROW: true, WINDER_GOING: true, WINDERS_UNFIT: true, WELL_COLUMN_CLAMPED: true, STRUCTURAL_NOTE: true, STAIRWELL_UNDER_WALL: true,
    SPIRAL_WIDTH: true, SPIRAL_GOING: true, SPIRAL_NARROW: true, SPIRAL_DIAMETER: true, SPIRAL_HEADROOM: true, STAIR_OVERLAP: true, STAIR_ROOM_NOT_ELIGIBLE: true, STAIR_FLOOR_MISMATCH: true, RAILING_IN_WALL: true,
  };
  // STAIR_ROOM_NOT_ELIGIBLE is an error with its own texts (editor.notEligibleNote, editor.issueRoomNotEligible), never a comfort warning line.
  it.each(Object.keys(codes).filter((code) => code !== 'STAIR_ROOM_NOT_ELIGIBLE'))('has en and tr warning text for %s', (code) => {
    expect((en.homes.stairs.editor.warn as Record<string, string>)[code]).toBeTruthy();
    expect((tr.homes.stairs.editor.warn as Record<string, string>)[code]).toBeTruthy();
  });
  it('has the agreed Turkish texts', () => {
    expect(tr.homes.stairs.editor.warn.STRUCTURAL_NOTE).toBe('Kolon ya da tam dolgu üst kat döşemesine dayanıyor; statik mühendis görüşü gerekir.');
    expect(tr.homes.stairs.editor.warn.WELL_COLUMN_CLAMPED).toBe("Kolon, balansman basamaklarına değmemesi için {{cm}} cm'ye küçültüldü.");
  });
  it('has a compliance label for every code in en and tr', () => {
    for (const c of ['RISER_MAX', 'GOING_MIN', 'BLONDEL', 'WIDTH_MIN', 'NOSING', 'WINDER_NARROW', 'WINDER_WALKLINE', 'EDGE_RAILING', 'FLIGHT_RAILING', 'BALUSTER_GAP', 'WALL_HANDRAIL', 'ESCAPE_HEADROOM']) {
      expect((en.homes.stairs.editor.v2.yonetmelik.items as Record<string, string>)[c]).toBeTruthy();
      expect((tr.homes.stairs.editor.v2.yonetmelik.items as Record<string, string>)[c]).toBeTruthy();
    }
  });
  it('maps 409 STAIR_VERSION_DOWNGRADE and shows its text on save', async () => {
    expect(stairWriteError(new ApiError(409, 'STAIR_VERSION_DOWNGRADE', 'x'))).toEqual({ kind: 'downgrade' });
    expect(stairWriteError(new ApiError(409, 'CONFLICT', 'x'))).toEqual({ kind: 'conflict' });
    const screen = await open(uParams);
    await press(screen, 'stair-width-inc');
    (client.PATCH as jest.Mock).mockResolvedValueOnce({ error: { statusCode: 409, code: 'STAIR_VERSION_DOWNGRADE', message: 'x' }, response: { ok: false, status: 409 } });
    await press(screen, 'stair-save');
    await waitFor(() => expect(screen.getByTestId('stair-error').props.children).toBe('This staircase was saved with a newer version; update the app.'));
  });
});

describe('plan', () => {
  it('draws the well outline and railing lines with the web stroke values', async () => {
    const params = { ...uParams, version: 2, well: { mode: 'INFILL', infill: { kind: 'LOW_WALL', height: 0.9, handrailOnTop: true } }, railings: { inner: { kind: 'BALUSTER' }, outer: { kind: 'BALUSTER' } } };
    const screen = await render(<HomeFloorPlan home={homeWith(params)} />);
    const well = screen.getByTestId('home-plan-stair-well-cs1-0');
    expect(well.props.strokeWidth).toBe(1.5);
    expect(well.props.strokeDasharray).toBeFalsy();
    const rail = screen.getByTestId('home-plan-stair-railing-cs1-0');
    expect(rail.props.strokeWidth).toBe(1);
  });
});
