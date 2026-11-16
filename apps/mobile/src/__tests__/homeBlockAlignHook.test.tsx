import { act, renderHook, waitFor } from '@testing-library/react-native';
import { proposeBlockAlignment } from '@keyif/scene-engine';
import { useBlockPlacement } from '../rooms/useBlockPlacement';
import { BLOCK_KEY, blockHome, TRUE_HOME } from '../test-utils/blockHome';
import i18n from '../i18n';
import { toast } from '../ui';

jest.mock('react-native-gesture-handler', () => jest.requireActual('../test-utils/gestureMocks').gestureHandlerMock());
jest.mock('react-native-reanimated', () => jest.requireActual('../test-utils/gestureMocks').reanimatedMock());
jest.mock('react-native-worklets', () => jest.requireActual('../test-utils/gestureMocks').workletsMock());
// Passes through; the NONE reasons the fixture cannot reach are answered by the mock.
jest.mock('@keyif/scene-engine', () => {
  const actual = jest.requireActual('@keyif/scene-engine');
  return { ...actual, proposeBlockAlignment: jest.fn(actual.proposeBlockAlignment) };
});
jest.mock('../ui/Toast', () => ({ ...jest.requireActual('../ui/Toast'), toast: { show: jest.fn() } }));
jest.mock('../api/client', () => ({ client: { GET: jest.fn(), PUT: jest.fn(), PATCH: jest.fn(), DELETE: jest.fn(), POST: jest.fn() }, useMe: jest.fn() }));

beforeAll(async () => { await i18n.changeLanguage('en'); });
const home = blockHome();
beforeEach(() => { jest.mocked(toast.show).mockClear(); });

async function mount(angle = 0) {
  const hook = await renderHook(() => useBlockPlacement(home, angle));
  await act(() => { hook.result.current.enter(BLOCK_KEY, 'l1'); });
  return hook;
}
type Hook = Awaited<ReturnType<typeof mount>>;
const poseOf = (hook: Hook, id: string) => {
  const s = hook.result.current.displayHome!.spaces.find((x) => x.id === id)!;
  return { x: s.x, z: s.z, rotationY: s.rotationY };
};
/** The door snap puts the block 11 cm across the wall from the old room: the one state of the fixture that is close enough to a wall to be aligned. */
async function snapDoors(hook: Hook) {
  await act(() => { hook.result.current.panel!.door.onOldRoom('o1'); });
  await act(() => { hook.result.current.panel!.door.onOldDoor('od'); });
  await act(() => { hook.result.current.panel!.door.onNewRoom('n1'); });
  await act(() => { hook.result.current.panel!.door.onNewDoor('nd'); });
}
const run = async (hook: Hook) => {
  await act(() => { hook.result.current.panel!.align.onRun(); });
  await waitFor(() => expect(hook.result.current.panel!.align.computing).toBe(false));
};

describe('Kaymaları düzelt in block mode (hook)', () => {
  it('MOVED: the block pose is applied through the commit path as ONE undo step, and Geri al restores the pose from before the press', async () => {
    const hook = await mount();
    await snapDoors(hook);
    const snapped = poseOf(hook, 'n1');
    await act(() => { hook.result.current.panel!.onNudge('left', true); });
    const nudged = poseOf(hook, 'n1');
    expect(nudged.x).toBeCloseTo(snapped.x - 0.05, 9);
    await run(hook);
    // the 5 cm the nudge took away are given back (the wall gap is in the band again), for every member alike
    expect(poseOf(hook, 'n1').x).toBeGreaterThan(nudged.x + 0.01);
    expect(hook.result.current.panel!.align.note).toBeNull();
    expect(hook.result.current.panel!.align.summary).not.toBeNull();
    const aligned = ['n1', 'n2', 'n3'].map((id) => poseOf(hook, id));
    expect(aligned[1]!.x - aligned[0]!.x).toBeCloseTo(TRUE_HOME.n2.x - TRUE_HOME.n1.x, 6);
    await act(() => { hook.result.current.panel!.onUndo(); });
    expect(poseOf(hook, 'n1')).toEqual(nudged);
    expect(hook.result.current.panel!.align.summary).toBeNull();
    // one more undo is the nudge: the align added exactly one step
    await act(() => { hook.result.current.panel!.onUndo(); });
    expect(poseOf(hook, 'n1').x).toBeCloseTo(snapped.x, 9);
  });

  it('MOVED: the summary names the new rooms once, the rooms that stay, and the counts; it goes away with the next change', async () => {
    const hook = await mount();
    await snapDoors(hook);
    await act(() => { hook.result.current.panel!.onNudge('left', true); });
    await run(hook);
    const summary = hook.result.current.panel!.align.summary!;
    expect(summary.empty).toBe(false);
    expect(summary.moves).toEqual([{ id: 'block', text: expect.stringMatching(/^New rooms: .*cm right/), big: false }]);
    expect(summary.fixedText).toBe('Stayed in place: Salon, Mutfak');
    expect(summary.counts.length).toBeGreaterThan(0);
    await act(() => { hook.result.current.panel!.onNudge('up', false); });
    expect(hook.result.current.panel!.align.summary).toBeNull();
  });

  it('NONE (already aligned): nothing changes, no undo step is added, one plain sentence is shown', async () => {
    const hook = await mount();
    await snapDoors(hook);
    const before = ['n1', 'n2', 'n3'].map((id) => poseOf(hook, id));
    await run(hook);
    expect(hook.result.current.panel!.align.note).toBe('The new rooms already sit against the walls.');
    expect(hook.result.current.panel!.align.summary).toBeNull();
    expect(['n1', 'n2', 'n3'].map((id) => poseOf(hook, id))).toEqual(before);
    // the one undo step is the door snap, not the align
    await act(() => { hook.result.current.panel!.onUndo(); });
    expect(hook.result.current.panel!.canUndo).toBe(false);
    expect(hook.result.current.panel!.align.note).toBeNull();
  });

  it('NONE (no shared wall or door with the home: the block still beside the plan): says so and changes nothing', async () => {
    const hook = await mount();
    const before = ['n1', 'n2', 'n3'].map((id) => poseOf(hook, id));
    await run(hook);
    expect(hook.result.current.panel!.align.note).toBe('No shared wall or door with the rooms of the home was found.');
    expect(['n1', 'n2', 'n3'].map((id) => poseOf(hook, id))).toEqual(before);
    expect(hook.result.current.panel!.canUndo).toBe(false);
  });

  it.each([
    ['LIMIT', 'The shift or turn is too large: move and turn the block closer by hand.'],
    ['OVERLAPS', 'The new rooms overlap a room of the home: separate the block by hand.'],
    ['UNSOLVABLE', 'No correction was found.'],
    ['GROUP_FIXED', 'No correction was found.'],
    ['UNCARRIED_MEMBERS', 'No correction was found.'],
    ['NO_MEMBERS', 'No correction was found.'],
    ['NOT_RIGID', 'No correction was found.'],
  ] as const)('NONE (%s) shows one plain sentence and changes nothing', async (reason, text) => {
    jest.mocked(proposeBlockAlignment).mockReturnValueOnce({ kind: 'NONE', reason } as never);
    const hook = await mount();
    await run(hook);
    expect(hook.result.current.panel!.align.note).toBe(text);
    expect(hook.result.current.panel!.canUndo).toBe(false);
  });

  it('NONE with residuals: the sentence stays and the same residual lines as a MOVED card are listed under it', async () => {
    const hook = await mount();
    jest.mocked(proposeBlockAlignment).mockReturnValueOnce({
      kind: 'NONE',
      reason: 'LIMIT',
      summary: {
        move: { spaceId: 'n1', dx: 0, dz: 0, dRotationDeg: 0 }, big: false, moves: [], fixedSpaceIds: ['o1'],
        before: { crossings: 0, flagged: 0, overlaps: 0 }, after: { crossings: 0, flagged: 0, overlaps: 0 }, blocked: [],
        residual: [
          { pairKey: 'n1:1|o1:1', spaceIds: ['n1', 'o1'], wallIndexes: [1, 1], d: 0.4, reason: 'THICK' },
          { pairKey: 'n1|o1', spaceIds: ['n1', 'o1'], wallIndexes: null, d: null, reason: 'NESTED' },
        ],
      },
    } as never);
    await run(hook);
    const { note, noteLines, summary } = hook.result.current.panel!.align;
    expect(note).toBe('The shift or turn is too large: move and turn the block closer by hand.');
    expect(summary).toBeNull();
    expect(noteLines.map((l) => l.key)).toEqual(['r-n1:1|o1:1-THICK', 'r-n1|o1-NESTED']);
    expect(noteLines[0]!.text).toContain('40');
    expect(hook.result.current.panel!.canUndo).toBe(false);
  });

  it('NONE without residuals has no lines', async () => {
    const hook = await mount();
    await run(hook);
    expect(hook.result.current.panel!.align.noteLines).toEqual([]);
  });

  it('is cancelled, not applied, when the draft/base changed while it computed (stale result): the engine is not asked and nothing is shown', async () => {
    const hook = await mount();
    await snapDoors(hook);
    await act(() => { hook.result.current.panel!.onNudge('left', true); });
    const before = ['n1', 'n2', 'n3'].map((id) => poseOf(hook, id));
    jest.mocked(proposeBlockAlignment).mockClear();
    await act(() => { hook.result.current.panel!.align.onRun(); });
    expect(hook.result.current.panel!.align.computing).toBe(true);
    // The block is entered again under the calculation: a new base and a new history.
    await act(() => { hook.result.current.enter(BLOCK_KEY, 'l1'); });
    await waitFor(() => expect(hook.result.current.panel!.align.computing).toBe(false));
    expect(proposeBlockAlignment).not.toHaveBeenCalled();
    expect(toast.show).toHaveBeenCalledWith('The calculation was cancelled because the plan changed meanwhile. Press Fix the shifts again.');
    expect(hook.result.current.panel!.align.note).toBeNull();
    expect(hook.result.current.panel!.align.summary).toBeNull();
    expect(['n1', 'n2', 'n3'].map((id) => poseOf(hook, id))).not.toEqual(before);
  });

  it('says it in Turkish', async () => {
    await act(async () => { await i18n.changeLanguage('tr'); });
    try {
      const hook = await mount();
      await run(hook);
      expect(hook.result.current.panel!.align.note).toBe('Evdeki odalarla ortak duvar ya da kapı bulunamadı.');
      jest.mocked(proposeBlockAlignment).mockReturnValueOnce({ kind: 'NONE', reason: 'LIMIT' });
      await run(hook);
      expect(hook.result.current.panel!.align.note).toBe('Kayma ya da dönme çok büyük: bloğu elle yaklaştırıp döndürün.');
    } finally { await act(async () => { await i18n.changeLanguage('en'); }); }
  });

  it('while it computes the buttons are off and the other pose actions do nothing', async () => {
    const hook = await mount();
    await snapDoors(hook);
    await act(() => { hook.result.current.panel!.onNudge('left', true); });
    await act(() => { hook.result.current.panel!.align.onRun(); });
    expect(hook.result.current.panel!.align.computing).toBe(true);
    expect(hook.result.current.panel!.align.disabled).toBe(true);
    const during = poseOf(hook, 'n1');
    await act(() => { hook.result.current.panel!.onNudge('up', false); });
    expect(poseOf(hook, 'n1')).toEqual(during);
    await waitFor(() => expect(hook.result.current.panel!.align.computing).toBe(false));
  });
});
