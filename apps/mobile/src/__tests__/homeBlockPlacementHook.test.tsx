import { act, renderHook } from '@testing-library/react-native';
import { applyPlacementDraft, blockCentre, blockDraft, blockStartPose, homePlan, rotateBlockAbout, sessionBlocks, translateBlock, type BlockSpaceLike } from '@keyif/scene-engine';
import { blockPayload, blockStart, pendingBlocks } from '../rooms/blockPlacement';
import { useBlockPlacement } from '../rooms/useBlockPlacement';
import { BLOCK_KEY, blockHome } from '../test-utils/blockHome';
import { planInputOf } from '../test-utils/placementHome';
import { toSession, TRUE_HOME } from '../test-utils/blockHome';
import i18n from '../i18n';

jest.mock('react-native-gesture-handler', () => jest.requireActual('../test-utils/gestureMocks').gestureHandlerMock());
jest.mock('react-native-reanimated', () => jest.requireActual('../test-utils/gestureMocks').reanimatedMock());
jest.mock('react-native-worklets', () => jest.requireActual('../test-utils/gestureMocks').workletsMock());
jest.mock('../api/client', () => ({ client: { GET: jest.fn(), PUT: jest.fn(), PATCH: jest.fn(), DELETE: jest.fn(), POST: jest.fn() }, useMe: jest.fn() }));

beforeAll(async () => { await i18n.changeLanguage('en'); });
const home = blockHome();
const block = () => sessionBlocks(home.spaces as unknown as BlockSpaceLike[])[0]!;
const members = () => block().members;
const START = () => blockStart(home, block());

async function mount(h = home, angle = 0) {
  const hook = await renderHook(() => useBlockPlacement(h, angle));
  await act(() => { hook.result.current.enter(BLOCK_KEY, 'l1'); });
  return hook;
}
type Hook = Awaited<ReturnType<typeof mount>>;
const poseOf = (hook: Hook, id: string) => {
  const s = hook.result.current.displayHome!.spaces.find((x) => x.id === id)!;
  return { x: s.x, z: s.z, rotationY: s.rotationY, placed: s.placed };
};
function expectBlock(hook: Hook, pose: ReturnType<typeof START>) {
  const expected = blockDraft(members(), pose);
  for (const [id, p] of Object.entries(expected)) {
    const got = poseOf(hook, id);
    expect(got.placed).toBe(true);
    expect(got.x).toBeCloseTo(p.x, 9);
    expect(got.z).toBeCloseTo(p.z, 9);
    expect(got.rotationY).toBeCloseTo(p.rotationY, 9);
  }
}
const drag = async (hook: Hook, from: [number, number], to: [number, number]) => {
  await act(() => { hook.result.current.view!.onDrag(from, 'start', 50); });
  await act(() => { hook.result.current.view!.onDrag(to, 'move', 50); });
  await act(() => { hook.result.current.view!.onDrag(to, 'end', 50); });
};

describe('the pending block of a home', () => {
  it('is the unplaced rooms of one session; a home without a session pose has none', () => {
    const list = pendingBlocks(home);
    expect(list).toHaveLength(1);
    expect(list[0]!.key).toBe(BLOCK_KEY);
    expect(list[0]!.members.map((m) => m.id)).toEqual(['n1', 'n2', 'n3']);
    expect(pendingBlocks({ ...home, spaces: home.spaces.filter((s) => s.placed) } as never)).toEqual([]);
    // A member placed by hand leaves the block.
    const handPlaced = { ...home, spaces: home.spaces.map((s) => (s.id === 'n3' ? { ...s, placed: true, sessionPose: null } : s)) } as never;
    expect(pendingBlocks(handPlaced)[0]!.members.map((m) => m.id)).toEqual(['n1', 'n2']);
  });

  it('starts one metre right of the placed bounds of its level, at the top of them (the strip rule)', () => {
    const start = START();
    const applied = applyPlacementDraft(home, blockDraft(members(), start));
    const plan = homePlan(planInputOf(applied), 'l1');
    const xs = plan.rooms.filter((r) => ['n1', 'n2', 'n3'].includes(r.spaceId)).flatMap((r) => r.polygon.map((p) => p[0]));
    const zs = plan.rooms.filter((r) => ['n1', 'n2', 'n3'].includes(r.spaceId)).flatMap((r) => r.polygon.map((p) => p[1]));
    // O1 and O2 span x 0..5, z 0..8.11.
    expect(Math.min(...xs)).toBeCloseTo(6, 9);
    expect(Math.min(...zs)).toBeCloseTo(0, 9);
    expect(start.yaw).toBe(0);
    expect(blockStartPose(homePlan(planInputOf(home), 'l1').bounds, members())).toEqual(start);
  });

  it('the save body names every member once, with its draft pose and a normalised angle, and nothing else', () => {
    const draft = { n1: { x: 1, z: 2, rotationY: 7 }, n2: { x: 3, z: 4, rotationY: -7 }, n3: { x: 5, z: 6, rotationY: 0.5 }, o1: { x: 9, z: 9, rotationY: 0 } };
    const body = blockPayload(members(), draft);
    expect(body.spaces.map((s) => s.id)).toEqual(['n1', 'n2', 'n3']);
    expect(body.spaces[0]!.rotationY).toBeCloseTo(7 - 2 * Math.PI, 9);
    expect(body.spaces[1]!.rotationY).toBeCloseTo(-7 + 2 * Math.PI, 9);
    expect(body.spaces[2]).toEqual({ id: 'n3', x: 5, z: 6, rotationY: 0.5 });
    // A member the draft lacks is still named, at its session pose in the start block (never left out: the server answers 409 for a partial block).
    expect(blockPayload(members(), {}).spaces).toHaveLength(3);
  });
});

describe('block mode (hook)', () => {
  it('opens with the members drawn placed at the start pose, the start being the history origin (not an undo step)', async () => {
    const hook = await mount();
    expect(hook.result.current.active).toBe(true);
    expectBlock(hook, START());
    expect(hook.result.current.panel!.canUndo).toBe(false);
    expect(hook.result.current.dirty).toBe(false);
    expect(hook.result.current.panel!.count).toBe(3);
  });

  it('a drag moves every member by the same delta: the poses equal blockDraft of the moved block', async () => {
    const hook = await mount();
    await drag(hook, [7, 1], [9.25, 3.5]);
    expectBlock(hook, translateBlock(START(), 2.25, 2.5));
    expect(hook.result.current.panel!.canUndo).toBe(true);
    expect(hook.result.current.dirty).toBe(true);
  });

  it('a drag is carried by one shared transform from the start block pose to the live one while it moves', async () => {
    const hook = await mount();
    await act(() => { hook.result.current.view!.onDrag([7, 1], 'start', 50); });
    await act(() => { hook.result.current.view!.onDrag([8, 2], 'move', 50); });
    const s = START();
    expect(hook.result.current.view!.transform.get()).toEqual([1, s.dx, s.dz, s.yaw, s.dx + 1, s.dz + 1, s.yaw]);
    expect(hook.result.current.view!.draggingIds?.size).toBe(3);
    await act(() => { hook.result.current.view!.onDrag([8, 2], 'end', 50); });
  });

  it('the transform goes back to identity one frame after the commit that holds the new pose, not in the same frame', async () => {
    const frames: FrameRequestCallback[] = [];
    jest.spyOn(globalThis, 'requestAnimationFrame').mockImplementation((callback) => { frames.push(callback); return frames.length; });
    jest.spyOn(globalThis, 'cancelAnimationFrame').mockImplementation(() => undefined);
    const hook = await mount();
    await drag(hook, [7, 1], [8, 1]);
    expect(hook.result.current.view!.transform.get()[0]).toBe(1);
    await act(() => { for (const frame of frames.splice(0)) frame(0); });
    expect(hook.result.current.view!.transform.get()[0]).toBe(0);
    jest.restoreAllMocks();
  });

  it('a rotation turns the whole block about its centre: the poses equal blockDraft of rotateBlockAbout', async () => {
    const hook = await mount();
    await act(() => { hook.result.current.panel!.onRotate(90); });
    const centre = blockCentre(members(), START())!;
    expectBlock(hook, rotateBlockAbout(START(), centre, Math.PI / 2));
    await act(() => { hook.result.current.panel!.onRotate(-1); });
    expectBlock(hook, rotateBlockAbout(rotateBlockAbout(START(), centre, Math.PI / 2), blockCentre(members(), rotateBlockAbout(START(), centre, Math.PI / 2))!, -Math.PI / 180));
  });

  it('a nudge moves the block by 1 cm in the view direction (the view angle is undone)', async () => {
    const hook = await mount(home, Math.PI / 2);
    await act(() => { hook.result.current.panel!.onNudge('right', false); });
    // viewToHome(right 0.01, down 0, angle pi/2) = [0, -0.01]
    expectBlock(hook, translateBlock(START(), 0, -0.01));
  });

  it('each of drag and rotate is one undo step for all three members; Geri al twice is the start', async () => {
    const hook = await mount();
    await drag(hook, [7, 1], [8, 1]);
    await act(() => { hook.result.current.panel!.onRotate(90); });
    await act(() => { hook.result.current.panel!.onUndo(); });
    expectBlock(hook, translateBlock(START(), 1, 0));
    expect(hook.result.current.panel!.canUndo).toBe(true);
    await act(() => { hook.result.current.panel!.onUndo(); });
    expectBlock(hook, START());
    expect(hook.result.current.panel!.canUndo).toBe(false);
  });

  it('a block moved onto an old room marks the overlap (the pair has one member in the block); at the start there is no mark', async () => {
    const hook = await mount();
    expect(hook.result.current.panel!.marks).toMatchObject({ crossings: 0, overlaps: 0 });
    expect(hook.result.current.view!.crossingIds.size).toBe(0);
    // n1 lies at x 6..10 (z 0..3) after the start; 7 m left puts it inside O1 (x 0..5, z 0..4).
    await drag(hook, [8, 1], [1, 1]);
    const marks = hook.result.current.panel!.marks;
    expect(marks.overlaps).toBeGreaterThanOrEqual(1);
    expect((marks.crossings ?? 0) + marks.overlaps).toBeGreaterThan(0);
    expect(hook.result.current.view!.crossingIds.has('n1')).toBe(true);
    expect(hook.result.current.view!.crossingIds.has('o1')).toBe(true);
  });

  it('Vazgeç leaves the block pending: nothing is written, the mode closes, the block is still listed', async () => {
    const hook = await mount();
    await act(() => { hook.result.current.panel!.onCancel(); });
    expect(hook.result.current.active).toBe(false);
    expect(hook.result.current.pending).toEqual([{ key: BLOCK_KEY, count: 3 }]);
  });

  it('every move keeps the members rigid: the distances between member origins do not change', async () => {
    const hook = await mount();
    const dist = () => {
      const a = poseOf(hook, 'n1'), b = poseOf(hook, 'n3');
      return Math.hypot(a.x - b.x, a.z - b.z);
    };
    const before = dist();
    await drag(hook, [7, 1], [11, -3]);
    await act(() => { hook.result.current.panel!.onRotate(90); });
    expect(dist()).toBeCloseTo(before, 9);
    expect(toSession(TRUE_HOME.n1).x).toBeDefined();
  });
});
