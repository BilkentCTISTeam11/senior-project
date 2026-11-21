import { act, render, renderHook, waitFor } from '@testing-library/react-native';
import { interiorWallJunctions, structureWarnings } from '@keyif/scene-engine';
import type { RoomStructure, StructureOpening } from '@keyif/scene-schema';
import { InteriorWallList } from '../capture/InteriorOpeningList';
import { interiorDraftIssues, interiorWallNumbers, maxDropCm, newInteriorWallReasons, structuresPatchBody, withDrop } from '../capture/interiorWallEdits';
import { retrimmedTees, withThickness, wallThicknessStep } from '../capture/wallThickness';
import { fetchServerCapabilities, resetServerCapabilities, useServerCapability } from '../api/serverCapabilities';
import { FloorPlanCanvas } from '../rooms/FloorPlanCanvas';
import { rectangle, roomDocument } from '../rooms/configurator';
import i18n from '../i18n';

jest.mock('react-native-gesture-handler', () => jest.requireActual('../test-utils/gestureMocks').gestureHandlerMock());
jest.mock('react-native-reanimated', () => jest.requireActual('../test-utils/gestureMocks').reanimatedMock());
jest.mock('react-native-worklets', () => jest.requireActual('../test-utils/gestureMocks').workletsMock());
const mockFetch = jest.fn();
jest.mock('../api/nativeFetch', () => ({ fetchWithoutNativeCacheBuster: (...args: unknown[]) => mockFetch(...args) }));

const wall = (patch: Partial<RoomStructure> = {}): RoomStructure => ({ id: 'a', kind: 'WALL', shape: 'RECT', x: 2, z: 1.5, width: 3, depth: 0.1, rotationY: 0, ...patch });
const room = { floorPolygon: rectangle(4, 3), ceilingHeight: 2.5 };

beforeEach(async () => { jest.clearAllMocks(); resetServerCapabilities(); await i18n.changeLanguage('tr'); });

describe('P3-2g-i i3: server capability', () => {
  const reply = (body: unknown, ok = true) => mockFetch.mockResolvedValue({ ok, status: ok ? 200 : 500, json: async () => body });
  it('reads GET /health capabilities once and caches them', async () => {
    reply({ status: 'ok', capabilities: ['family-read@1', 'structure-drop@1'] });
    expect(await fetchServerCapabilities()).toContain('structure-drop@1');
    await fetchServerCapabilities();
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(mockFetch.mock.calls[0]![0]).toMatch(/\/health$/);
  });
  it('the hook is true only when the key is listed, false on failure and without the key', async () => {
    reply({ capabilities: ['structure-drop@1'] });
    const yes = await renderHook(() => useServerCapability('structure-drop@1'));
    await waitFor(() => expect(yes.result.current).toBe(true));
    resetServerCapabilities();
    reply({ capabilities: ['family-read@1'] });
    const no = await renderHook(() => useServerCapability('structure-drop@1'));
    await act(async () => { await fetchServerCapabilities(); });
    expect(no.result.current).toBe(false);
    resetServerCapabilities();
    reply({}, false);
    const failed = await renderHook(() => useServerCapability('structure-drop@1'));
    await act(async () => { await fetchServerCapabilities().catch(() => undefined); });
    expect(failed.result.current).toBe(false);
    // A failed answer is not remembered.
    reply({ capabilities: ['structure-drop@1'] });
    expect(await fetchServerCapabilities()).toContain('structure-drop@1');
  });
});

describe('P3-2g-i i3: plan and rows', () => {
  it('draws a hanging wall dashed and a full wall solid', async () => {
    const document = roomDocument(rectangle(4, 3), 2.5, []);
    const screen = await render(<FloorPlanCanvas document={document} structures={[wall({ id: 'full' }), wall({ id: 'beam', z: 0.5, drop: 0.4 })]} />);
    expect(screen.getByTestId('structure-footprint-beam').props.strokeDasharray).toEqual(['6', '4']);
    expect(screen.getByTestId('structure-footprint-full').props.strokeDasharray).toBeUndefined();
  });

  const list = (structures: RoomStructure[], extra: Record<string, unknown> = {}, openings: StructureOpening[] = []) => (
    <InteriorWallList structures={structures} structureOpenings={openings} numbers={interiorWallNumbers(structures)} selectedWallId={null}
      selectedOpeningId={null} disabled={false} onSelectWall={jest.fn()} onSelectOpening={jest.fn()} onRemoveWall={jest.fn()}
      onRemoveOpening={jest.fn()} onKind={jest.fn()} {...extra} />);
  it('wall rows say "tavandan 40 cm" / "hangs 40 cm"', async () => {
    const screen = await render(list([wall({ drop: 0.4 })]));
    expect(screen.getByText('İ1 · 3,00 m · 10 cm · açıklık yok · tavandan 40 cm')).toBeTruthy();
    await act(async () => { await i18n.changeLanguage('en'); });
    await screen.rerender(list([wall({ drop: 0.4 })]));
    expect(screen.getByText(/· hangs 40 cm$/)).toBeTruthy();
  });
  it('a full wall has no drop text', async () => {
    const screen = await render(list([wall()]));
    expect(screen.queryByText(/tavandan/)).toBeNull();
  });
  it('the opening kinds of a hanging wall are disabled, with the reason; a full wall keeps them', async () => {
    const opening: StructureOpening = { id: 'o', structureId: 'a', type: 'DOOR', width: 0.8, height: 2, sillHeight: 0, offset: 0.5, swing: 'NONE' };
    const beam = await render(list([wall({ drop: 0.4 })], { selectedOpeningId: 'o', selectedWallId: 'a' }, [opening]));
    expect(beam.getByTestId('capture-interior-opening-kind-DOOR').props.accessibilityState.disabled).toBe(true);
    expect(beam.getByTestId('capture-interior-opening-hanging-note').props.children).toBe('Tavandan sarkan duvara kapı ya da pencere eklenemez.');
    expect(beam.getByTestId('capture-interior-wall-hanging-note-1')).toBeTruthy();
    const full = await render(list([wall()], { selectedOpeningId: 'o' }, [opening]));
    expect(full.getByTestId('capture-interior-opening-kind-DOOR').props.accessibilityState.disabled).toBe(false);
    expect(full.queryByTestId('capture-interior-opening-hanging-note')).toBeNull();
  });
  it('shows the non-blocking hidden-by-ceiling warning under the wall', async () => {
    const beam = wall({ drop: 0.2 });
    const ceiling = [{ id: 'c', x: 0, z: 0, width: 4, depth: 3, elevation: 0.3 }];
    const warnings = structureWarnings({ ...room, ceilingAreas: ceiling, structures: [beam] });
    expect(warnings.map((w) => w.code)).toEqual(['STRUCTURE_HIDDEN_BY_CEILING']);
    const screen = await render(list([beam], { warnings }));
    expect(screen.getByTestId('capture-interior-wall-warning-1-STRUCTURE_HIDDEN_BY_CEILING').props.children)
      .toBe('Bu duvar üstündeki alçaltılmış tavandan daha az sarkıyor, bu yüzden görünmüyor.');
  });
});

describe('P3-2g-i i3: edits and checks', () => {
  it('structuresPatchBody spreads the stored structure (drop kept) and sends no drop when there is none', () => {
    const [beam, full] = structuresPatchBody([wall({ drop: 0.4 }), wall({ id: 'b' })]);
    expect(beam).toEqual(wall({ drop: 0.4 }));
    expect('drop' in full!).toBe(false);
    expect('drop' in structuresPatchBody([withDrop(wall({ drop: 0.4 }), null)])[0]!).toBe(false);
  });
  it('maxDropCm: 70 cm at 2.5 m, 50 cm over a 20 cm raised floor (outline overlap), at most 90', () => {
    const raised = [{ id: 'r', x: 0, z: 0, width: 2, depth: 3, elevation: 0.2 }];
    expect(maxDropCm({ ceilingHeight: 2.5 })).toBe(70);
    expect(maxDropCm({ ceilingHeight: 3.5 })).toBe(90);
    expect(maxDropCm({ ceilingHeight: 2.5, raisedAreas: raised })).toBe(50);
    expect(maxDropCm({ ceilingHeight: 2.5, raisedAreas: raised }, wall({ x: 3, width: 1 }))).toBe(70);
    expect(maxDropCm({ ceilingHeight: 2.5, raisedAreas: raised }, wall({ x: 1, width: 1 }))).toBe(50);
    // A polygon outline (LV-5c) counts, not its bounding rectangle.
    const triangle = [{ id: 't', x: 0, z: 0, width: 4, depth: 3, elevation: 0.4, polygon: [[0, 0], [1, 0], [0, 1]] as [number, number][] }];
    expect(maxDropCm({ ceilingHeight: 2.5, raisedAreas: triangle }, wall({ x: 3, z: 2.5, width: 1 }))).toBe(70);
  });
  it('the checks get the loaded room: a beam over a raised floor is refused (HEADROOM), and passes without it', () => {
    const beam = withDrop(wall({ x: 1, width: 1 }), 60);
    const raised = [{ id: 'r', x: 0, z: 0, width: 2, depth: 3, elevation: 0.2 }];
    expect(newInteriorWallReasons({ ...room, raisedAreas: raised }, [], [], [], beam)).toEqual(['HEADROOM']);
    expect(newInteriorWallReasons(room, [], [], [], beam)).toEqual([]);
    expect(interiorDraftIssues({ ...room, raisedAreas: raised }, [], [beam], []).structures.map((i) => i.code)).toEqual(['STRUCTURE_DROP_HEADROOM']);
  });
  it('R7: a beam may cross a full wall; two beams may not', () => {
    const full = wall({ id: 'f', x: 2, z: 1.5, width: 2, rotationY: Math.PI / 2 });
    const across = wall({ id: 'n', x: 2, z: 1.5, width: 2, drop: 0.4 });
    expect(newInteriorWallReasons(room, [], [full], [], across)).toEqual([]);
    expect(newInteriorWallReasons(room, [], [{ ...full, drop: 0.4 }], [], across)).toContain('CROSSING');
    expect(newInteriorWallReasons(room, [], [full], [], wall({ id: 'n', x: 2, z: 1.5, width: 2 }))).toContain('CROSSING');
  });
  it('R7: a hanging wall meeting a door is a junction only when the door reaches above its underside', () => {
    const host = wall({ id: 'h' });
    const beam = wall({ id: 'b', x: 2, z: 0.5, width: 2, rotationY: Math.PI / 2, drop: 0.4 });
    expect(interiorWallJunctions(host, [beam], { top: 2.0, ceilingHeight: 2.5 })).toEqual([]);
    expect(interiorWallJunctions(host, [beam], { top: 2.2, ceilingHeight: 2.5 })).toHaveLength(1);
  });
});

describe('P3-2g-i i3 (R15): thickening a full wall does not retrim a beam', () => {
  const full = wall();
  // Both end on the full wall's +Z face (z 1.55) from the +Z side.
  const tee = (patch: Partial<RoomStructure>) => wall({ id: 'b', x: 2, z: 2.275, width: 1.45, rotationY: -Math.PI / 2, ...patch });
  it('a full T follows the moved face, a beam does not', () => {
    const after = withThickness(full, 0.15, 2);
    expect(retrimmedTees([after, tee({})], [], full, after, 2).retrimmed).toEqual(['b']);
    const beam = retrimmedTees([after, tee({ drop: 0.4 })], [], full, after, 2);
    expect(beam.retrimmed).toEqual([]);
    expect(beam.structures[1]).toEqual(tee({ drop: 0.4 }));
  });
  it('thickening a beam does not retrim a full wall either, and wallThicknessStep keeps the beam', () => {
    const beamHost = wall({ drop: 0.4 });
    const after = withThickness(beamHost, 0.15, 2);
    expect(retrimmedTees([after, tee({})], [], beamHost, after, 2).retrimmed).toEqual([]);
    const step = wallThicknessStep(room, [], [full, tee({ drop: 0.4 })], [], 'a', 5, 2);
    expect(step).toMatchObject({ ok: true, retrimmed: [] });
    const own = wallThicknessStep(room, [], [beamHost], [], 'a', 5, 2);
    expect(own).toMatchObject({ ok: true });
    if (own?.ok) expect(own.structures[0]!.drop).toBe(0.4);
  });
});
