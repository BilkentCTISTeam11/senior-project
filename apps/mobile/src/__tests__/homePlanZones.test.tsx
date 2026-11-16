import { cleanup, fireEvent, render, within } from '@testing-library/react-native';
import { homePlan, type HomePlanInput } from '@keyif/scene-engine';
import { HomeAreaTableCard } from '../capture/HomeAreaTableCard';
import type { HomeDetail } from '../capture/homeCapture.api';
import { HomeFloorPlan } from '../rooms/HomeFloorPlan';
import { resetGestures, resetSharedValues } from '../test-utils/gestureMocks';
import i18n from '../i18n';

jest.mock('react-native-gesture-handler', () => jest.requireActual('../test-utils/gestureMocks').gestureHandlerMock());
jest.mock('react-native-reanimated', () => jest.requireActual('../test-utils/gestureMocks').reanimatedMock());
jest.mock('react-native-worklets', () => jest.requireActual('../test-utils/gestureMocks').workletsMock());
// The engine functions are spied (calls pass through) to see which voids the plan and the area table are given.
jest.mock('@keyif/scene-engine', () => {
  const actual = jest.requireActual('@keyif/scene-engine');
  return { ...actual, homePlan: jest.fn(actual.homePlan), homeSpaceVoids: jest.fn(actual.homeSpaceVoids), homeAreaTable: jest.fn(actual.homeAreaTable) };
});
const engine = jest.requireMock('@keyif/scene-engine') as { homePlan: jest.Mock; homeSpaceVoids: jest.Mock; homeAreaTable: jest.Mock };

const rect = (w: number, d: number) => [[0, 0], [w, 0], [w, d], [0, d]];
const ZONE = { id: 'z1', name: 'Mutfak', roomType: 'KITCHEN', polygon: [[0, 0], [3.1, 0], [3.1, 4], [0, 4]], source: 'USER' };
const space = (id: string, levelId: string, w: number, d: number, ceilingHeight: number, zones?: unknown[]) => ({
  id, levelId, kind: 'ROOM', roomType: 'LIVING', elevation: 0, rotationY: 0, x: 0, z: 0, placed: true,
  room: { id: `r-${id}`, name: id, invalid: false, ceilingHeight, floorPolygon: rect(w, d), openings: [], structures: [], structureOpenings: [], ...(zones ? { zones } : {}) },
});
// A 6 x 4 salon of 5.4 m ceiling under the first floor's 10 x 6 room: a gallery void on level l1; its left 3.1 m is the kitchen zone (12,4 m²).
const json = (extra: Record<string, unknown> = {}) => ({
  id: 'h1', name: 'Flat', customName: null, createdAt: '2026-11-15T10:00:00Z', updatedAt: '2026-11-15T10:00:00Z',
  levels: [{ id: 'l0', name: 'Ground', elevation: 0, sortOrder: 0 }, { id: 'l1', name: 'First', elevation: 2.8, sortOrder: 1 }],
  spaces: [space('s-a', 'l0', 6, 4, 5.4, [ZONE]), space('s-b', 'l1', 10, 6, 2.6)],
  connections: [], ...extra,
});
const homeOf = (extra: Record<string, unknown> = {}) => json(extra) as unknown as HomeDetail;
const textOf = (node: { props: { children?: unknown } }): unknown => {
  const child = node.props.children as { props?: { children?: unknown } } | string | undefined;
  return typeof child === 'object' && child?.props ? child.props.children : child;
};

beforeEach(async () => { jest.clearAllMocks(); resetGestures(); resetSharedValues(); await i18n.changeLanguage('tr'); });
afterEach(async () => { await cleanup(); });

describe('zones reach the engine (P3-4 S6)', () => {
  it('a home from the API read whose room has a zone yields one plan zone', () => {
    const plan = homePlan(homeOf() as unknown as HomePlanInput, 'l0');
    expect(plan.rooms[0]!.zones).toHaveLength(1);
    expect(plan.rooms[0]!.zones[0]).toMatchObject({ id: 'z1', name: 'Mutfak', area: 12.4 });
  });
});

describe('HomeFloorPlan zones and voids', () => {
  it('draws a dashed 12 % tint of the zone colour with its name and area in Turkish', async () => {
    const screen = await render(<HomeFloorPlan home={homeOf()} levelId="l0" />);
    const zone = screen.getByTestId('home-plan-zone-z1');
    expect(zone.props.strokeDasharray).toBeTruthy();
    expect(zone.props.fillOpacity).toBeCloseTo(0.12, 2);
    expect(textOf(screen.getByTestId('home-plan-zone-name-z1'))).toBe('Mutfak');
    expect(textOf(screen.getByTestId('home-plan-zone-area-z1'))).toBe('12,4 m²');
    expect(screen.getByTestId('home-plan-room-s-a')).toBeTruthy();
  });
  it('uses the English number format in English', async () => {
    await i18n.changeLanguage('en');
    const screen = await render(<HomeFloorPlan home={homeOf()} levelId="l0" />);
    expect(textOf(screen.getByTestId('home-plan-zone-area-z1'))).toBe('12.4 m²');
  });
  it('draws nothing extra for a room without zones', async () => {
    const screen = await render(<HomeFloorPlan home={homeOf({ spaces: [space('s-a', 'l0', 6, 4, 2.6), space('s-b', 'l1', 10, 6, 2.6)] })} levelId="l0" />);
    expect(screen.queryByTestId('home-plan-zone-z1')).toBeNull();
  });
  it('draws the gallery void on the upper level with BOŞLUK / VOID and none on the lower level', async () => {
    const upper = await render(<HomeFloorPlan home={homeOf()} levelId="l1" />);
    expect(upper.getByTestId('home-plan-void-SPACE:s-a:l1:0')).toBeTruthy();
    expect(textOf(upper.getByTestId('home-plan-void-label-SPACE:s-a:l1:0'))).toBe('BOŞLUK');
    await cleanup();
    await i18n.changeLanguage('en');
    const en = await render(<HomeFloorPlan home={homeOf()} levelId="l1" />);
    expect(textOf(en.getByTestId('home-plan-void-label-SPACE:s-a:l1:0'))).toBe('VOID');
    await cleanup();
    const lower = await render(<HomeFloorPlan home={homeOf()} levelId="l0" />);
    expect(lower.queryByTestId('home-plan-void-SPACE:s-a:l1:0')).toBeNull();
  });
});

describe('the space voids are derived once per home version', () => {
  it('re-renders and stair draft frames (same spaces and levels, new connections) do not derive again; the level plan gets the voids', async () => {
    const h = homeOf();
    const screen = await render(<HomeFloorPlan home={h} levelId="l1" />);
    expect(engine.homeSpaceVoids).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 4; i += 1) await screen.rerender(<HomeFloorPlan home={{ ...h, connections: [] } as unknown as HomeDetail} levelId="l1" />);
    expect(engine.homeSpaceVoids).toHaveBeenCalledTimes(1);
    expect(engine.homePlan.mock.calls.length).toBeGreaterThanOrEqual(5);
    const voids = engine.homeSpaceVoids.mock.results[0]!.value;
    for (const call of engine.homePlan.mock.calls) expect(call[2]).toEqual({ voids: expect.any(Array) });
    expect(engine.homePlan.mock.calls.some((call) => call[2].voids === voids)).toBe(true);
    // A new saved version of the spaces derives again.
    await screen.rerender(<HomeFloorPlan home={{ ...h, spaces: [...h.spaces] } as unknown as HomeDetail} levelId="l1" />);
    expect(engine.homeSpaceVoids).toHaveBeenCalledTimes(2);
  });
  it('the ghost level and the frozen strip only need room outlines: they are given no voids; the drawn plan gets the one derivation', async () => {
    const h = homeOf();
    const layout = { baseHome: h, shared: null, selectedId: null, selectedBodyId: null, draggingId: null, handPlacedIds: new Set(), crossingIds: new Set(), ghostLevelId: 'l0',
      snapLines: [], readout: null, transform: { get: () => [0, 0, 0, 0, 0, 0, 0], set: jest.fn() }, onSelect: jest.fn(), onDrag: jest.fn() };
    await render(<HomeFloorPlan home={h} levelId="l1" layout={layout as never} />);
    expect(engine.homeSpaceVoids).toHaveBeenCalledTimes(1);
    const options = engine.homePlan.mock.calls.map((call) => call[2] as { voids: unknown[] });
    expect(options.every((o) => Array.isArray(o.voids))).toBe(true);
    expect(options.filter((o) => o.voids.length === 0).length).toBeGreaterThanOrEqual(2);
    expect(options.some((o) => o.voids === engine.homeSpaceVoids.mock.results[0]!.value)).toBe(true);
  });
  it('carries the zone with the selected room: its outline sits in the room group the drag transform moves; its label is hidden while dragging', async () => {
    const h = homeOf();
    const layout = (draggingId: string | null) => ({ baseHome: h, shared: null, selectedId: 's-a', selectedBodyId: null, draggingId, handPlacedIds: new Set(), crossingIds: new Set(), ghostLevelId: null,
      snapLines: [], readout: null, transform: { get: () => [0, 0, 0, 0, 0, 0, 0], set: jest.fn() }, onSelect: jest.fn(), onDrag: jest.fn() }) as never;
    const screen = await render(<HomeFloorPlan home={h} levelId="l0" layout={layout(null)} />);
    expect(within(screen.getByTestId('home-plan-selected-group')).getByTestId('home-plan-zone-z1')).toBeTruthy();
    expect(screen.getByTestId('home-plan-zone-name-z1')).toBeTruthy();
    await screen.rerender(<HomeFloorPlan home={h} levelId="l0" layout={layout('s-a')} />);
    expect(screen.queryByTestId('home-plan-zone-name-z1')).toBeNull();
  });
});

describe('HomeAreaTableCard zone sub-rows', () => {
  it('lists the zone rows under their room, lighter, with an en dash, type and area; the totals are unchanged', async () => {
    const screen = await render(<HomeAreaTableCard home={homeOf()} />);
    await fireEvent.press(screen.getByTestId('home-area-table-toggle'));
    const z0 = screen.getByTestId('area-zone-s-a-0'), z1 = screen.getByTestId('area-zone-s-a-1');
    expect(z0).toHaveTextContent('– Mutfak · Mutfak · 12,40 m²');
    expect(z1).toHaveTextContent('– s-a · Salon · 11,60 m²');
    expect(screen.queryByTestId('area-zone-s-b-0')).toBeNull();
    const total = screen.getByTestId('home-area-total').props.children;
    await cleanup();
    const without = await render(<HomeAreaTableCard home={homeOf({ spaces: [space('s-a', 'l0', 6, 4, 5.4), space('s-b', 'l1', 10, 6, 2.6)] })} />);
    await fireEvent.press(without.getByTestId('home-area-table-toggle'));
    expect(without.getByTestId('home-area-total').props.children).toBe(total);
    expect(without.queryByTestId('area-zone-s-a-0')).toBeNull();
  });
  it('computes the table with the memoised voids once per version', async () => {
    const h = homeOf();
    const screen = await render(<HomeAreaTableCard home={h} />);
    await screen.rerender(<HomeAreaTableCard home={h} />);
    await fireEvent.press(screen.getByTestId('home-area-table-toggle'));
    expect(engine.homeSpaceVoids).toHaveBeenCalledTimes(1);
    expect(engine.homeAreaTable).toHaveBeenCalledTimes(1);
    expect(engine.homeAreaTable.mock.calls[0]![1]).toEqual({ voids: engine.homeSpaceVoids.mock.results[0]!.value });
  });
});
