// @vitest-environment jsdom
import type * as ReactI18next from 'react-i18next';
import type * as HomesApi from './homes.api';
import type * as ScenePkg from '@keyif/scene-engine';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, createContext, useContext, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  applyPlacementDraft, blockCentre, blockDoorSnap, blockDraft, blockPoseFromMember, blockStartPose, homePlan, placementToHome, rotateBlockAbout, sessionBlocks,
  type BlockMember, type BlockPose, type PlacementDraft,
} from '@keyif/scene-engine';
import { rotateY, type Vec2 } from '@keyif/scene-schema';
import { ApiError } from '../api/client';
import { fit } from './HomePlanSvg';
import { HomePlacementPanel } from './HomePlacementPanel';
import type { HomeDetail } from './homes.api';
import { frozenStripPlan, placementFitExtent } from './placementView';

/**
 * P3-5 5b S6 (docs/tasks/mobile/P3-5-resume-later.md Rev 2): the web BLOCK mode of the placement panel. The members of one scan session
 * (unplaced spaces with the same `sessionPose.key`) are dragged and turned as ONE rigid block; one gesture is one undo step; Kaydet is one
 * `PUT /homes/:id/capture-blocks/:key/placement` with every member; a door snap (5c) lands the block on an old room's door.
 */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof ReactI18next>()),
  useTranslation: () => ({ t: (key: string, o?: Record<string, unknown>) => (o ? `${key}${JSON.stringify(o)}` : key), i18n: { resolvedLanguage: 'en' } }),
}));
const api = vi.hoisted(() => ({ save: vi.fn(), block: vi.fn(), link: vi.fn(), refetch: vi.fn() }));
vi.mock('./homes.api', async (importOriginal) => ({
  ...(await importOriginal<typeof HomesApi>()),
  savePlacements: (...args: unknown[]) => api.save(...args),
  placeCaptureBlock: (...args: unknown[]) => api.block(...args),
  addDoorConnection: (...args: unknown[]) => api.link(...args),
  refetchHome: (...args: unknown[]) => api.refetch(...args),
}));
const snap = vi.hoisted(() => ({ calls: [] as unknown[][], override: null as null | (() => unknown) }));
const blockAlign = vi.hoisted(() => ({ calls: [] as unknown[][], override: null as null | (() => unknown) }));
vi.mock('@keyif/scene-engine', async (importOriginal) => {
  const real = await importOriginal<typeof ScenePkg>();
  return {
    ...real,
    blockDoorSnap: (...args: Parameters<typeof ScenePkg.blockDoorSnap>) => {
      snap.calls.push(args);
      return snap.override ? (snap.override() as ReturnType<typeof ScenePkg.blockDoorSnap>) : real.blockDoorSnap(...args);
    },
    proposeBlockAlignment: (...args: Parameters<typeof ScenePkg.proposeBlockAlignment>) => {
      blockAlign.calls.push(args);
      return blockAlign.override ? (blockAlign.override() as ReturnType<typeof ScenePkg.proposeBlockAlignment>) : real.proposeBlockAlignment(...args);
    },
  };
});

type P = [number, number];
const W = 800, H = 520;
const RECT = { left: 0, top: 0, width: W, height: H, right: W, bottom: H, x: 0, y: 0, toJSON: () => ({}) };
const deg = (d: number) => (d * Math.PI) / 180;
const rect = (w: number, d: number): P[] => [[0, 0], [w, 0], [w, d], [0, d]];
const angleDiff = (a: number, b: number) => { let d = (a - b) % (2 * Math.PI); if (d > Math.PI) d -= 2 * Math.PI; if (d <= -Math.PI) d += 2 * Math.PI; return d; };

const door = (id: string, wallIndex: number, offset: number, width = 0.9) => ({ id, wallIndex, type: 'DOOR', width, height: 2.1, sillHeight: 0, offset, swing: 'NONE' });
interface SpaceOver { x?: number; z?: number; rotationY?: number; placed?: boolean; levelId?: string; polygon?: P[]; openings?: unknown[]; sessionPose?: { key: string; x: number; z: number; rotationY: number } | null; name?: string }
const space = (id: string, o: SpaceOver = {}) => ({
  id, levelId: o.levelId ?? 'l0', kind: 'ROOM', roomType: null, x: o.x ?? 0, z: o.z ?? 0, rotationY: o.rotationY ?? 0, elevation: 0, placed: o.placed ?? true,
  scanPose: null, captureManaged: o.placed === false, sessionPose: o.sessionPose ?? null,
  room: { id: `r-${id}`, name: o.name ?? id, ceilingHeight: 2.6, floorPolygon: o.polygon ?? rect(4, 3), invalid: false, openings: o.openings ?? [], structureOpenings: [], structures: [], raisedAreas: [] },
});

/** Where the new session's frame sits in the session's own coordinates: n1 at (1, 2) turned 0.4 rad, n2 15 cm beyond its right wall. */
const R = 0.4;
const sessionPoses = (r: number) => {
  const s1 = { x: 1, z: 2, rotationY: r };
  const [dx, dz] = rotateY([4.15, 0], r);
  return { s1, s2: { x: s1.x + dx, z: s1.z + dz, rotationY: r } };
};
const KEY = 'aaaaaaaa-0000-4000-8000-000000000001';
interface HomeOpts { memberLevel?: 'l0' | 'l1'; newWidth?: number; updatedAt?: string; secondBlock?: boolean; noBlock?: boolean; sessionRotation?: number }
/** Old rooms a (4 x 3 at the origin, a door on its right wall at z 1.45) and c (below it); a pending block n1 + n2 of session KEY. */
function makeHome(o: HomeOpts = {}): HomeDetail {
  const level = o.memberLevel ?? 'l0';
  const sp = (pose: { x: number; z: number; rotationY: number }, key = KEY) => (o.noBlock ? null : { key, ...pose });
  const { s1, s2 } = sessionPoses(o.sessionRotation ?? R);
  return {
    id: 'h1', name: 'Home', customName: null, createdAt: '', updatedAt: o.updatedAt ?? 'u1',
    levels: [{ id: 'l0', name: 'Ground', elevation: 0, sortOrder: 0 }, { id: 'l1', name: 'First', elevation: 2.8, sortOrder: 1 }],
    spaces: [
      space('a', { openings: [door('da', 1, 1.0)] }),
      space('c', { z: 3.15 }),
      space('n1', { placed: false, levelId: level, sessionPose: sp(s1), openings: [door('nd', 3, 1.05, o.newWidth ?? 0.9)] }),
      space('n2', { placed: false, levelId: level, sessionPose: sp(s2), openings: [door('nd2', 3, 1.05)] }),
      ...(o.secondBlock ? [space('m1', { placed: false, openings: [door('md', 1, 1.0)], sessionPose: { key: 'bbbbbbbb-0000-4000-8000-000000000002', x: 0, z: 0, rotationY: 0 } })] : []),
    ],
    connections: [],
  } as unknown as HomeDetail;
}
const membersOf = (h: HomeDetail, key = KEY): BlockMember[] => sessionBlocks(h.spaces as never).find((b) => b.key === key)!.members;
const startBlock = (h: HomeDetail, level = 'l0'): BlockPose => blockStartPose(homePlan(h, level).bounds, membersOf(h));
const startDraft = (h: HomeDetail, level = 'l0'): PlacementDraft => blockDraft(membersOf(h), startBlock(h, level));

let root: ReturnType<typeof createRoot> | undefined;
let host: HTMLElement | undefined;
let frames: (() => void)[] = [];
let spyRect: { mockRestore: () => void } | undefined;
const onClose = vi.fn();
const onDirty = vi.fn();
let queryClient: QueryClient;

interface HostProps { home: HomeDetail; levelId: string; blockKey: string | null }
const HostProps = createContext<HostProps>(null as unknown as HostProps);
function Host() {
  const { home, levelId, blockKey } = useContext(HostProps);
  const [selected, setSelected] = useState<string | null>(null);
  return <HomePlacementPanel home={home} levelId={levelId} viewAngle={0} selectedSpaceId={selected} onSelect={setSelected} onClose={onClose} onDirtyChange={onDirty} blockKey={blockKey} />;
}
let router: ReturnType<typeof createMemoryRouter>;
const tree = (home: HomeDetail, levelId: string, blockKey: string | null) => (
  <QueryClientProvider client={queryClient}>
    <HostProps.Provider value={{ home, levelId, blockKey }}>
      <RouterProvider router={router} />
    </HostProps.Provider>
  </QueryClientProvider>
);
async function mount(home: HomeDetail, o: { levelId?: string; blockKey?: string | null } = {}) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  router = createMemoryRouter([{ path: '/', element: <Host /> }, { path: '/away', element: <p data-testid="away">away</p> }], { initialEntries: ['/'] });
  await act(async () => { root!.render(tree(home, o.levelId ?? 'l0', o.blockKey === undefined ? KEY : o.blockKey)); });
}
const rerender = async (home: HomeDetail, levelId = 'l0', blockKey: string | null = KEY) => { await act(async () => { root!.render(tree(home, levelId, blockKey)); }); };

beforeEach(() => {
  queryClient = new QueryClient();
  frames = [];
  spyRect = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(RECT);
  vi.stubGlobal('requestAnimationFrame', (cb: () => void) => frames.push(cb));
  vi.stubGlobal('cancelAnimationFrame', () => {});
  api.save.mockReset();
  api.block.mockReset();
  api.link.mockReset();
  api.refetch.mockReset();
  snap.calls = [];
  snap.override = null;
  blockAlign.calls = [];
  blockAlign.override = null;
  onClose.mockReset();
  onDirty.mockReset();
});
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  host?.remove();
  host = undefined;
  spyRect?.mockRestore();
  vi.unstubAllGlobals();
});

const q = (id: string) => host!.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const qa = (id: string) => [...host!.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)];
const svg = () => host!.querySelector<SVGSVGElement>('[data-testid="home-plan"]')!;
const click = async (el: Element | null | undefined) => { await act(async () => { el!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); }); };
const ptr = (type: string, c: P, o: { buttons?: number } = {}) => new MouseEvent(type, { bubbles: true, cancelable: true, clientX: Math.round(c[0]), clientY: Math.round(c[1]), button: 0, buttons: o.buttons ?? 1 });
const flushFrames = async () => { await act(async () => { while (frames.length) frames.shift()!(); }); };
const press = async (key: string, o: { shift?: boolean } = {}) => {
  await act(async () => { svg().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, shiftKey: o.shift })); });
};
const saveButton = () => q('placement-save') as HTMLButtonElement;
const undoButton = () => q('placement-undo') as HTMLButtonElement;
type Body = { baseUpdatedAt: string; spaces: { id: string; x: number; z: number; rotationY: number }[] };
const blockCall = (n = 0) => api.block.mock.calls[n]! as [string, string, Body];

/** The plan's projection while `draft` is the draft (the extent is the frozen base plus the drawn block). */
const projection = (h: HomeDetail, draft: PlacementDraft, level = 'l0') => {
  const base = homePlan(h, level);
  const drawn = frozenStripPlan(base, homePlan(applyPlacementDraft(h as never, draft) as never, level));
  return fit(placementFitExtent(base, 0, 0.5, drawn)!, 0);
};
const centreOfMember = (h: HomeDetail, draft: PlacementDraft, id: string): Vec2 => {
  const s = h.spaces.find((x) => x.id === id)!;
  const p = draft[id]!;
  const poly = s.room.floorPolygon;
  const cx = poly.reduce((a, v) => a + v[0], 0) / poly.length, cz = poly.reduce((a, v) => a + v[1], 0) / poly.length;
  const [rx, rz] = rotateY([cx, cz], p.rotationY);
  return [rx + p.x, rz + p.z];
};
/** Press on member `id` at the current draft, move to `to` (home metres), release. */
async function dragMember(h: HomeDetail, draft: PlacementDraft, id: string, delta: Vec2, level = 'l0') {
  const f = projection(h, draft, level);
  const from = centreOfMember(h, draft, id);
  const a = f.project(from), b = f.project([from[0] + delta[0], from[1] + delta[1]]);
  const mid: P = [a[0] + (b[0] - a[0]) / 2, a[1] + (b[1] - a[1]) / 2];
  await act(async () => { svg().dispatchEvent(ptr('pointerdown', a)); });
  await act(async () => { svg().dispatchEvent(ptr('pointermove', mid)); });
  await flushFrames();
  await act(async () => { svg().dispatchEvent(ptr('pointermove', b)); });
  await flushFrames();
  await act(async () => { svg().dispatchEvent(ptr('pointerup', b, { buttons: 0 })); });
}
/** The block pose a saved body implies, plus the largest deviation of any member from the rigid `blockDraft` of that pose (m / rad). */
function rigidity(h: HomeDetail, body: Body) {
  const members = membersOf(h);
  const first = body.spaces.find((s) => s.id === members[0]!.id)!;
  const block = blockPoseFromMember(members[0]!.pose, first);
  const expected = blockDraft(members, block);
  let worst = 0;
  for (const s of body.spaces) {
    const e = expected[s.id]!;
    worst = Math.max(worst, Math.abs(s.x - e.x), Math.abs(s.z - e.z), Math.abs(angleDiff(s.rotationY, e.rotationY)));
  }
  return { block, worst };
}
const savedHome = (h: HomeDetail, updatedAt = 'u2'): HomeDetail => ({ ...h, updatedAt, spaces: h.spaces.map((s) => (s.id.startsWith('n') ? { ...s, placed: true, sessionPose: null } : s)) }) as HomeDetail;

// ---- block mode beside the single-room mode ------------------------------------------------------------------------------------

it('without a block key a home with a pending block behaves as the single-room mode (nothing is drawn as a block)', async () => {
  await mount(makeHome(), { blockKey: null });
  expect(q('placement-banner')?.textContent).toBe('homes.placement.banner');
  expect(q('placement-block')).toBeNull();
  expect(saveButton().disabled).toBe(true);
  expect(undoButton().disabled).toBe(true);
  expect(onDirty).not.toHaveBeenCalledWith(true);
});

it('block mode: the members start at blockStartPose beside the plan, Kaydet is on and nothing counts as unsaved yet', async () => {
  const h = makeHome();
  await mount(h);
  expect(q('placement-block')).not.toBeNull();
  expect(q('placement-banner')?.textContent).toBe('homes.placement.block.banner');
  expect(host!.querySelector('[data-space-id="n1"]')).not.toBeNull();
  expect(host!.querySelector('[data-space-id="n2"]')).not.toBeNull();
  expect(saveButton().disabled).toBe(false);
  expect(undoButton().disabled).toBe(true);
  expect(onDirty).not.toHaveBeenCalledWith(true);
  api.block.mockResolvedValue(savedHome(h));
  await click(saveButton());
  const [homeId, key, body] = blockCall();
  expect(homeId).toBe('h1');
  expect(key).toBe(KEY);
  const expected = startDraft(h);
  expect(body.spaces.map((s) => s.id)).toEqual(['n1', 'n2']);
  for (const s of body.spaces) {
    expect(s.x).toBeCloseTo(expected[s.id]!.x, 9);
    expect(s.z).toBeCloseTo(expected[s.id]!.z, 9);
    expect(Math.abs(angleDiff(s.rotationY, expected[s.id]!.rotationY))).toBeLessThan(1e-9);
  }
  // The block sits to the right of the placed bounds with the 1 m strip gap.
  const bounds = homePlan(h, 'l0').bounds!;
  const minX = Math.min(...membersOf(h).flatMap((m) => m.room.floorPolygon.map((p) => placementToHome(expected[m.id]!, [p[0], p[1]])[0])));
  expect(minX).toBeCloseTo(bounds.maxX + 1, 9);
});

it('dragging ANY member moves every member by the same rigid transform, in one undo step', async () => {
  const h = makeHome();
  await mount(h);
  const start = startDraft(h);
  await dragMember(h, start, 'n2', [-1.2, 0.5]);
  expect(onDirty).toHaveBeenCalledWith(true);
  expect(undoButton().disabled).toBe(false);
  api.block.mockResolvedValue(savedHome(h));
  await click(saveButton());
  expect(api.block).toHaveBeenCalledTimes(1);
  const body = blockCall()[2];
  const { block, worst } = rigidity(h, body);
  // Every member equals blockDraft(members, block) (the pointer is rounded to whole pixels, the rigidity is exact).
  expect(worst).toBeLessThan(1e-9);
  // ... the block did not turn and moved by about the dragged delta (within the pixel rounding).
  expect(block.yaw).toBeCloseTo(startBlock(h).yaw, 9);
  expect(block.dx - startBlock(h).dx).toBeCloseTo(-1.2, 1);
  expect(block.dz - startBlock(h).dz).toBeCloseTo(0.5, 1);
});

it('dragging the OTHER member gives the same kind of rigid move, and undo puts the whole block back in one press', async () => {
  const h = makeHome();
  await mount(h);
  const start = startDraft(h);
  await dragMember(h, start, 'n1', [0.4, 1.1]);
  expect(undoButton().disabled).toBe(false);
  await click(undoButton());
  expect(undoButton().disabled).toBe(true);
  expect(onDirty).toHaveBeenLastCalledWith(false);
  api.block.mockResolvedValue(savedHome(h));
  await click(saveButton());
  const expected = start;
  for (const s of blockCall()[2].spaces) {
    expect(s.x).toBeCloseTo(expected[s.id]!.x, 9);
    expect(s.z).toBeCloseTo(expected[s.id]!.z, 9);
  }
});

it('the rotate control turns the whole block about blockCentre; two quick presses coalesce into one undo step like nudges', async () => {
  const h = makeHome();
  await mount(h);
  const members = membersOf(h);
  const b0 = startBlock(h);
  const b1 = rotateBlockAbout(b0, blockCentre(members, b0)!, deg(1));
  const b2 = rotateBlockAbout(b1, blockCentre(members, b1)!, deg(1));
  expect((q('placement-rotate-left') as HTMLButtonElement).disabled).toBe(false);
  await click(q('placement-rotate-left'));
  await click(q('placement-rotate-left'));
  api.block.mockResolvedValue(savedHome(h));
  await click(saveButton());
  const got = rigidity(h, blockCall()[2]);
  expect(got.worst).toBeLessThan(1e-9);
  // blockCentre moves with the block as a rigid body: turning about the (moved) centre twice equals the sum of two rotations about their own centres.
  expect(got.block.dx).toBeCloseTo(b2.dx, 9);
  expect(got.block.dz).toBeCloseTo(b2.dz, 9);
  expect(angleDiff(got.block.yaw, b2.yaw)).toBeCloseTo(0, 9);
  expect(angleDiff(got.block.yaw, b0.yaw)).toBeCloseTo(deg(2), 9);
});

it('a 90 degree turn asks first, then turns the block in ONE step; the arrow keys nudge the block 1 cm', async () => {
  const h = makeHome();
  await mount(h);
  await click(q('placement-advanced'));
  await click(q('placement-turn-left90'));
  expect(q('placement-dialog')).not.toBeNull();
  await click(q('placement-dialog-confirm'));
  expect(undoButton().disabled).toBe(false);
  await click(undoButton());
  expect(undoButton().disabled).toBe(true); // the turn was ONE step
  await press('ArrowRight');
  await press('ArrowRight');
  api.block.mockResolvedValue(savedHome(h));
  await click(saveButton());
  const body = blockCall()[2];
  const { block, worst } = rigidity(h, body);
  expect(worst).toBeLessThan(1e-9);
  expect(block.dx - startBlock(h).dx).toBeCloseTo(0.02, 9);
  expect(block.dz).toBeCloseTo(startBlock(h).dz, 9);
});

it('marks count only the pairs with one member in the block, drawn rooms flag overlaps and the save prompt names the crossings', async () => {
  // Session frame turned 0: the new rooms are axis-aligned, so a room dropped on the old one has parallel walls that cross.
  const h = makeHome({ sessionRotation: 0 });
  await mount(h);
  const none = q('placement-block-marks')!.textContent!;
  expect(none).toBe('homes.placement.block.marksNone');
  const start = startDraft(h);
  // Drag n1 onto the old room a: the block overlaps it.
  const target = centreOfMember(h, { a: { x: 0, z: 0, rotationY: 0 } } as never, 'a');
  const from = centreOfMember(h, start, 'n1');
  await dragMember(h, start, 'n1', [target[0] + 1 - from[0], target[1] + 0.5 - from[1]]);
  const text = q('placement-block-marks')!.textContent!;
  expect(text.startsWith('homes.placement.block.marks{')).toBe(true);
  const counts = JSON.parse(text.slice('homes.placement.block.marks'.length)) as { overlaps: number; crossings: number };
  expect(counts.overlaps).toBeGreaterThanOrEqual(1);
  expect(counts.crossings).toBeGreaterThanOrEqual(1);
  // Red crossing walls are on the plan and Kaydet asks before saving.
  expect(qa('home-plan-crossing').length).toBeGreaterThan(0);
  api.block.mockResolvedValue(savedHome(h));
  await click(saveButton());
  expect(api.block).not.toHaveBeenCalled();
  expect(q('placement-dialog')).not.toBeNull();
  await click(q('placement-dialog-confirm'));
  expect(api.block).toHaveBeenCalledTimes(1);
});

it('a SKEWED block (the normal case: an arbitrary session frame) dropped on an old room still asks before saving', async () => {
  // Default session frame (0.4 rad): the walls are not parallel, so `sharedWalls` has no CROSSING note, but the rooms overlap.
  const h = makeHome();
  await mount(h);
  const start = startDraft(h);
  const target = centreOfMember(h, { a: { x: 0, z: 0, rotationY: 0 } } as never, 'a');
  const from = centreOfMember(h, start, 'n1');
  await dragMember(h, start, 'n1', [target[0] - from[0], target[1] - from[1]]);
  const counts = JSON.parse(q('placement-block-marks')!.textContent!.slice('homes.placement.block.marks'.length)) as { overlaps: number; crossings: number };
  expect(counts.overlaps).toBeGreaterThanOrEqual(1);
  api.block.mockResolvedValue(savedHome(h));
  await click(saveButton());
  expect(api.block).not.toHaveBeenCalled();
  const dialog = q('placement-dialog')!;
  expect(dialog).not.toBeNull();
  expect(dialog.textContent).toContain('homes.placement.block.saveOverlap');
  await click(q('placement-dialog-cancel'));
  expect(api.block).not.toHaveBeenCalled();
  await click(saveButton());
  await click(q('placement-dialog-confirm'));
  expect(api.block).toHaveBeenCalledTimes(1);
});

it('a block that overlaps nothing saves without a prompt', async () => {
  const h = makeHome();
  await mount(h);
  api.block.mockResolvedValue(savedHome(h));
  await click(saveButton());
  expect(q('placement-dialog')).toBeNull();
  expect(api.block).toHaveBeenCalledTimes(1);
});

it('zones of a member move with it: the members\' drawn zones use moveRoomPose while the block is dragged', async () => {
  const h = makeHome();
  const n1 = h.spaces.find((s) => s.id === 'n1')!;
  (n1.room as { zones?: unknown[] }).zones = [{ id: 'z1', name: 'Nook', roomType: null, source: 'USER', polygon: [[0, 0], [2, 0], [2, 2], [0, 2]] }];
  await mount(h);
  expect(qa('home-plan-zone-z1')).toHaveLength(1);
  const start = startDraft(h);
  const f = projection(h, start);
  const from = centreOfMember(h, start, 'n2');
  const a = f.project(from), b = f.project([from[0] - 1, from[1]]);
  await act(async () => { svg().dispatchEvent(ptr('pointerdown', a)); });
  await act(async () => { svg().dispatchEvent(ptr('pointermove', b)); });
  await flushFrames();
  // While moving the whole block (both members) is carried by one transform: n1's zone sits in a moving group.
  const moving = qa('home-plan-moving');
  // Dragging n2 carries n1 as well (and n1's zone), by the same transform.
  for (const id of ['n1', 'n2']) expect(host!.querySelector(`[data-space-id="${id}"] [data-testid="home-plan-moving"]`), id).not.toBeNull();
  expect(moving.length).toBeGreaterThanOrEqual(2);
  expect(qa('home-plan-moving').some((g) => g.querySelector('[data-testid="home-plan-zone-z1"]'))).toBe(true);
  const transforms = new Set(moving.map((g) => g.getAttribute('transform')));
  expect(transforms.size).toBe(1);
  await act(async () => { svg().dispatchEvent(ptr('pointerup', b, { buttons: 0 })); });
  expect(qa('home-plan-moving')).toHaveLength(0);
});

it('a gesture on an old room moves nothing in block mode', async () => {
  const h = makeHome();
  await mount(h);
  const start = startDraft(h);
  const f = projection(h, start);
  const a = f.project([2, 1.5]);
  const b = f.project([3, 2.5]);
  await act(async () => { svg().dispatchEvent(ptr('pointerdown', a)); });
  await act(async () => { svg().dispatchEvent(ptr('pointermove', b)); });
  await flushFrames();
  await act(async () => { svg().dispatchEvent(ptr('pointerup', b, { buttons: 0 })); });
  expect(undoButton().disabled).toBe(true);
  expect(qa('home-plan-moving')).toHaveLength(0);
});

// ---- save ------------------------------------------------------------------------------------------------------------------------

it('Kaydet is ONE PUT with the home\'s updatedAt and the exact member set, refreshes the home like the other placement saves, and closes', async () => {
  const h = makeHome();
  await mount(h);
  const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
  await click(q('placement-rotate-right'));
  const saved = savedHome(h);
  api.block.mockResolvedValue(saved);
  await click(saveButton());
  expect(api.block).toHaveBeenCalledTimes(1);
  expect(api.save).not.toHaveBeenCalled();
  const [homeId, key, body] = blockCall();
  expect([homeId, key]).toEqual(['h1', KEY]);
  expect(Object.keys(body).sort()).toEqual(['baseUpdatedAt', 'spaces']);
  expect(body.baseUpdatedAt).toBe('u1');
  expect(body.spaces.map((s) => Object.keys(s).sort())).toEqual([['id', 'rotationY', 'x', 'z'], ['id', 'rotationY', 'x', 'z']]);
  expect(body.spaces.map((s) => s.id).sort()).toEqual(['n1', 'n2']);
  expect(body.spaces.every((s) => s.rotationY > -Math.PI && s.rotationY <= Math.PI)).toBe(true);
  expect(queryClient.getQueryData(['homes', 'h1'])).toBe(saved);
  expect(invalidate).toHaveBeenCalledWith({ queryKey: ['homes', 'list'] });
  expect(api.link).not.toHaveBeenCalled();
  expect(onClose).toHaveBeenCalledTimes(1);
});

it('a double click on Kaydet sends one request', async () => {
  const h = makeHome();
  await mount(h);
  let release!: (v: HomeDetail) => void;
  api.block.mockReturnValue(new Promise<HomeDetail>((resolve) => { release = resolve; }));
  await act(async () => { saveButton().click(); saveButton().click(); });
  expect(api.block).toHaveBeenCalledTimes(1);
  await act(async () => { release(savedHome(h)); });
  expect(api.block).toHaveBeenCalledTimes(1);
  expect(onClose).toHaveBeenCalledTimes(1);
});

it.each([['BLOCK_CHANGED'], ['HOME_CHANGED']])('409 %s: the home is reloaded, the user is told, the block stays and Kaydet works against the new base', async (code) => {
  const h = makeHome();
  await mount(h);
  await press('ArrowRight');
  api.block.mockRejectedValueOnce(new ApiError({ statusCode: 409, code, message: 'x' }));
  const fresh = makeHome({ updatedAt: 'u2' });
  api.refetch.mockResolvedValue(fresh);
  await click(saveButton());
  expect(api.block).toHaveBeenCalledTimes(1);
  expect(api.refetch).toHaveBeenCalledTimes(1);
  expect(onClose).not.toHaveBeenCalled();
  expect(q('placement-notice')!.textContent).toBe('homes.placement.block.changed');
  await rerender(fresh);
  expect(q('placement-notice')!.textContent).toBe('homes.placement.block.changed');
  expect(q('placement-error')).toBeNull();
  api.block.mockResolvedValueOnce(savedHome(fresh, 'u3'));
  await click(saveButton());
  expect(api.block).toHaveBeenCalledTimes(2);
  expect(blockCall(1)[2].baseUpdatedAt).toBe('u2');
  // The user's nudge survived the reload (the members did not change).
  const { block } = rigidity(h, blockCall(1)[2]);
  expect(block.dx - startBlock(h).dx).toBeCloseTo(0.01, 9);
  expect(onClose).toHaveBeenCalledTimes(1);
});

it('a reload that took a member out of the block keeps the block pose for the members that are left', async () => {
  const h = makeHome();
  await mount(h);
  await press('ArrowRight');
  await press('ArrowRight');
  api.block.mockRejectedValueOnce(new ApiError({ statusCode: 409, code: 'BLOCK_CHANGED', message: 'x' }));
  // n2 was placed by hand elsewhere: it left the block.
  const fresh = makeHome({ updatedAt: 'u2' });
  fresh.spaces = fresh.spaces.map((sp) => (sp.id === 'n2' ? { ...sp, placed: true, sessionPose: null } : sp)) as HomeDetail['spaces'];
  api.refetch.mockResolvedValue(fresh);
  await click(saveButton());
  await rerender(fresh);
  expect(q('placement-notice')!.textContent).toBe('homes.placement.block.changed');
  expect(q('placement-block-names')!.textContent).toBe('n1');
  api.block.mockResolvedValueOnce(savedHome(fresh, 'u3'));
  await click(saveButton());
  const body = blockCall(1)[2];
  expect(body.spaces.map((sp) => sp.id)).toEqual(['n1']);
  const block = blockPoseFromMember(membersOf(fresh)[0]!.pose, body.spaces[0]!);
  expect(block.dx - startBlock(h).dx).toBeCloseTo(0.02, 9);
  expect(block.dz).toBeCloseTo(startBlock(h).dz, 9);
  expect(block.yaw).toBeCloseTo(startBlock(h).yaw, 9);
});

it('a block the user moved stays unsaved after a reload that recreated the history (a member left): the guard still asks', async () => {
  const h = makeHome();
  await mount(h);
  await press('ArrowRight');
  expect(onDirty).toHaveBeenLastCalledWith(true);
  const fresh = makeHome({ updatedAt: 'u2' });
  fresh.spaces = fresh.spaces.map((sp) => (sp.id === 'n2' ? { ...sp, placed: true, sessionPose: null } : sp)) as HomeDetail['spaces'];
  await rerender(fresh); // the members changed: the history is created again at the block's pose, undo cannot reach the start any more
  expect(undoButton().disabled).toBe(true);
  expect(onDirty).toHaveBeenLastCalledWith(true); // but the block is still where the user put it
  await act(async () => { void router.navigate('/away'); });
  expect(router.state.location.pathname).toBe('/');
  expect(document.querySelector('[data-testid="placement-dialog"]')).not.toBeNull();
});

it('a block the user never moved stays clean across the same reload', async () => {
  const h = makeHome();
  await mount(h);
  const fresh = makeHome({ updatedAt: 'u2' });
  fresh.spaces = fresh.spaces.map((sp) => (sp.id === 'n2' ? { ...sp, placed: true, sessionPose: null } : sp)) as HomeDetail['spaces'];
  await rerender(fresh);
  expect(onDirty).not.toHaveBeenCalledWith(true);
  await act(async () => { void router.navigate('/away'); });
  expect(router.state.location.pathname).toBe('/away');
});

it('after a reload in which the block is gone Kaydet is off and the user can only close', async () => {
  const h = makeHome();
  await mount(h);
  api.block.mockRejectedValueOnce(new ApiError({ statusCode: 409, code: 'BLOCK_CHANGED', message: 'x' }));
  const fresh = makeHome({ updatedAt: 'u2', noBlock: true });
  api.refetch.mockResolvedValue(fresh);
  await click(saveButton());
  await rerender(fresh);
  expect(q('placement-block-gone')).not.toBeNull();
  expect(q('placement-notice')!.textContent).toBe('homes.placement.block.changed');
  expect(q('placement-save')).toBeNull();
  await click(q('placement-block-gone-close'));
  expect(onClose).toHaveBeenCalledTimes(1);
});

it('Vazgeç leaves the block pending: nothing is sent; with changes it asks first', async () => {
  const h = makeHome();
  await mount(h);
  await click(q('placement-cancel'));
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(api.block).not.toHaveBeenCalled();
  onClose.mockReset();
  await press('ArrowLeft');
  await click(q('placement-cancel'));
  expect(onClose).not.toHaveBeenCalled();
  expect(q('placement-dialog')).not.toBeNull();
  await click(q('placement-dialog-confirm'));
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(api.block).not.toHaveBeenCalled();
  expect(api.save).not.toHaveBeenCalled();
});

// ---- door snap (5c) -------------------------------------------------------------------------------------------------------------

const snapInput = (h: HomeDetail, over: Record<string, unknown> = {}) => ({
  levels: h.levels, placed: h.spaces.filter((s) => s.placed), oldSpaceId: 'a', oldDoorId: 'da', members: membersOf(h), newSpaceId: 'n1', newDoorId: 'nd', ...over,
});
const pickDoors = async (newTarget = 'placement-door-pick-n1-nd', oldTarget = 'placement-door-pick-a-da') => {
  await click(q('placement-block-door'));
  await click(q(newTarget));
  await click(q(oldTarget));
};

it('door snap OK: a door of a block room, then a door of an old room lands the block as ONE undo step', async () => {
  const h = makeHome();
  await mount(h);
  await click(q('placement-block-door'));
  expect(q('placement-block-door-hint')!.textContent).toBe('homes.placement.block.doorHintNew');
  await click(q('placement-door-pick-n1-nd'));
  expect(q('placement-block-door-hint')!.textContent).toBe('homes.placement.block.doorHintOld');
  await click(q('placement-door-pick-a-da'));
  expect(snap.calls).toHaveLength(1);
  // The call passes the BASE placed rooms (never the members) and every member of the block.
  const call = snap.calls[0]![0] as { placed: { id: string }[]; members: { id: string }[]; oldSpaceId: string; oldDoorId: string; newSpaceId: string; newDoorId: string };
  expect(call.placed.map((s) => s.id).sort()).toEqual(['a', 'c']);
  expect(call.members.map((m) => m.id)).toEqual(['n1', 'n2']);
  expect([call.oldSpaceId, call.oldDoorId, call.newSpaceId, call.newDoorId]).toEqual(['a', 'da', 'n1', 'nd']);
  expect(q('placement-block-snap-result')!.textContent!.startsWith('homes.placement.block.snap.ok')).toBe(true);
  expect(q('placement-block-door-hint')).toBeNull();
  expect(undoButton().disabled).toBe(false);
  const real = blockDoorSnap(snapInput(h) as never);
  expect(real.reason).toBe('OK');
  api.block.mockResolvedValue(savedHome(h));
  api.link.mockResolvedValue(savedHome(h, 'u3'));
  await click(saveButton());
  const expected = blockDraft(membersOf(h), real.block!);
  for (const s of blockCall()[2].spaces) {
    expect(s.x).toBeCloseTo(expected[s.id]!.x, 9);
    expect(s.z).toBeCloseTo(expected[s.id]!.z, 9);
    expect(Math.abs(angleDiff(s.rotationY, expected[s.id]!.rotationY))).toBeLessThan(1e-9);
  }
});

it('door snap then Kaydet: the matched pair becomes a USER door connection after the block is placed', async () => {
  const h = makeHome();
  await mount(h);
  await pickDoors();
  const order: string[] = [];
  api.block.mockImplementation(async () => { order.push('block'); return savedHome(h); });
  const linked = savedHome(h, 'u3');
  api.link.mockImplementation(async () => { order.push('link'); return linked; });
  await click(saveButton());
  expect(order).toEqual(['block', 'link']);
  expect(api.link).toHaveBeenCalledTimes(1);
  // (`addDoorConnection` adds `kind: 'DOOR'`, see homes.api.block.test.ts.)
  expect(api.link).toHaveBeenCalledWith('h1', { spaceAId: 'a', openingAId: 'da', spaceBId: 'n1', openingBId: 'nd' });
  expect(queryClient.getQueryData(['homes', 'h1'])).toMatchObject({ updatedAt: 'u3' });
  expect(onClose).toHaveBeenCalledTimes(1);
});

it('a door snap followed by moving the block away does not create a door link', async () => {
  const h = makeHome();
  await mount(h);
  await pickDoors();
  await press('ArrowRight', { shift: true });
  for (let i = 0; i < 20; i++) await press('ArrowRight', { shift: true }); // 1.05 m away: the pair no longer meets
  api.block.mockResolvedValue(savedHome(h));
  await click(saveButton());
  expect(api.block).toHaveBeenCalledTimes(1);
  expect(api.link).not.toHaveBeenCalled();
  expect(onClose).toHaveBeenCalledTimes(1);
});

it('a failed door link keeps a "Kapıyı bağla" state after the block was placed; retry creates it, then the mode closes', async () => {
  const h = makeHome();
  await mount(h);
  await pickDoors();
  api.block.mockResolvedValue(savedHome(h));
  api.link.mockRejectedValueOnce(new ApiError({ statusCode: 500, code: 'X', message: 'x' }));
  await click(saveButton());
  expect(api.block).toHaveBeenCalledTimes(1);
  expect(onClose).not.toHaveBeenCalled();
  expect(q('placement-block-saved')).not.toBeNull();
  expect(q('placement-block-link-failed')).not.toBeNull();
  // The home in the cache is the placed one; the retry does not place the block again.
  await rerender(savedHome(h));
  api.link.mockResolvedValueOnce(savedHome(h, 'u3'));
  await click(q('placement-block-link-retry'));
  expect(api.link).toHaveBeenCalledTimes(2);
  expect(api.link.mock.calls[1]).toEqual(api.link.mock.calls[0]);
  expect(api.block).toHaveBeenCalledTimes(1);
  expect(onClose).toHaveBeenCalledTimes(1);
});

it('door snap WIDTH (real engine): a reason is shown, nothing moves, no link', async () => {
  const h = makeHome({ newWidth: 0.5 });
  await mount(h);
  await pickDoors();
  expect(blockDoorSnap(snapInput(h) as never).reason).toBe('WIDTH');
  expect(q('placement-block-snap-result')!.textContent!.startsWith('homes.placement.block.snap.WIDTH')).toBe(true);
  expect(undoButton().disabled).toBe(true);
  api.block.mockResolvedValue(savedHome(h));
  await click(saveButton());
  expect(api.link).not.toHaveBeenCalled();
  expect(blockCall()[2].spaces.map((s) => s.id)).toEqual(['n1', 'n2']);
});

it('door snap LEVEL (real engine): a block room on another level than the old door is refused with a reason', async () => {
  const h = makeHome({ memberLevel: 'l1' });
  await mount(h, { levelId: 'l1' });
  await click(q('placement-block-door'));
  await click(q('placement-door-pick-n1-nd'));
  await rerender(h, 'l0');
  await click(q('placement-door-pick-a-da'));
  expect(blockDoorSnap(snapInput(h) as never).reason).toBe('LEVEL');
  expect(q('placement-block-snap-result')!.textContent!.startsWith('homes.placement.block.snap.LEVEL')).toBe(true);
  expect(undoButton().disabled).toBe(true);
});

it('door snap NO_MATCH: a reason is shown and nothing moves', async () => {
  const h = makeHome();
  await mount(h);
  snap.override = () => ({ reason: 'NO_MATCH', block: null, candidates: [], widthDelta: 0, offsetAlong: 0, gapAcross: 0 });
  await pickDoors();
  expect(q('placement-block-snap-result')!.textContent!.startsWith('homes.placement.block.snap.NO_MATCH')).toBe(true);
  expect(undoButton().disabled).toBe(true);
  expect(q('placement-block-door-hint')).toBeNull();
});

it('door snap AMBIGUOUS: two candidates are offered, nothing moves until one is chosen, the choice is ONE step', async () => {
  const h = makeHome();
  await mount(h);
  const b1: BlockPose = { dx: 6, dz: 0.2, yaw: 0 };
  const b2: BlockPose = { dx: 20, dz: 4, yaw: Math.PI }; // clear of the old rooms: Kaydet does not prompt
  const cand = (block: BlockPose, overlap: number) => ({ block, overlap, widthDelta: 0, offsetAlong: 0, gapAcross: 0.11 });
  snap.override = () => ({ reason: 'AMBIGUOUS', block: b1, candidates: [cand(b1, 0.2), cand(b2, 0.25)], widthDelta: 0, offsetAlong: 0, gapAcross: 0.11 });
  await pickDoors();
  expect(undoButton().disabled).toBe(true);
  expect(qa('placement-block-candidate')).toHaveLength(0);
  const c0 = q('placement-block-candidate-0')!, c1 = q('placement-block-candidate-1')!;
  expect(c0).not.toBeNull();
  expect(c1).not.toBeNull();
  expect(q('placement-block-snap-result')!.textContent!.startsWith('homes.placement.block.snap.AMBIGUOUS')).toBe(true);
  await click(c1);
  expect(undoButton().disabled).toBe(false);
  expect(q('placement-block-candidate-0')).toBeNull();
  await click(undoButton());
  expect(undoButton().disabled).toBe(true); // one step
  // choose again and save: the second candidate's poses go out
  await pickDoors();
  await click(q('placement-block-candidate-1'));
  api.block.mockResolvedValue(savedHome(h));
  api.link.mockResolvedValue(savedHome(h, 'u3'));
  await click(saveButton());
  const expected = blockDraft(membersOf(h), b2);
  for (const s of blockCall()[2].spaces) {
    expect(s.x).toBeCloseTo(expected[s.id]!.x, 9);
    expect(s.z).toBeCloseTo(expected[s.id]!.z, 9);
  }
});

it('the old-door step offers only PLACED rooms (the rooms of another pending block are not anchors)', async () => {
  const h = makeHome({ secondBlock: true });
  await mount(h);
  await click(q('placement-block-door'));
  await click(q('placement-door-pick-n1-nd'));
  expect(q('placement-door-pick-a-da')).not.toBeNull();
  expect(host!.querySelector('[data-space-id="m1"]')).not.toBeNull(); // the other block is drawn in the strip ...
  expect(q('placement-door-pick-m1-md')).toBeNull(); // ... but its door is no anchor
  expect(q('placement-door-pick-n2-nd2')).toBeNull(); // and neither is a door of this block
});

it('the door tool can be left without choosing; only doors (not windows) are offered', async () => {
  const h = makeHome();
  const n1 = h.spaces.find((s) => s.id === 'n1')!;
  (n1.room.openings as unknown[]).push({ id: 'win', wallIndex: 0, type: 'WINDOW', width: 1, height: 1, sillHeight: 0.9, offset: 1, swing: 'NONE' });
  await mount(h);
  await click(q('placement-block-door'));
  expect(q('placement-door-pick-n1-win')).toBeNull();
  expect(q('placement-door-pick-n1-nd')).not.toBeNull();
  await click(q('placement-block-door'));
  expect(q('placement-door-pick-n1-nd')).toBeNull();
  expect(q('placement-block-door-hint')).toBeNull();
});

// ---- "Kaymaları düzelt" in block mode (P3-5 Rev 3: the block aligns as ONE rigid body) ---------------------------------------------

const alignButton = () => q('placement-align') as HTMLButtonElement;
/** The proposal runs in a timer (off the click path): press, let it run. */
const pressAlign = async () => {
  await click(alignButton());
  await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
};
const emptyStats = { crossings: 0, flagged: 0, overlaps: 0 };
const movedResult = (h: HomeDetail, block: BlockPose) => ({
  kind: 'MOVED',
  block,
  delta: { block, dx: 0, dz: 0, dRotation: 0 },
  proposed: {},
  summary: {
    move: { spaceId: 'n1', dx: 0.3, dz: 0, dRotationDeg: 0 }, big: false,
    moves: membersOf(h).map((m) => ({ spaceId: m.id, dx: 0.3, dz: 0, dRotationDeg: 0, big: false })),
    fixedSpaceIds: ['a', 'c'], before: { crossings: 1, flagged: 0, overlaps: 0 }, after: emptyStats, residual: [], blocked: [],
  },
});

it('block align MOVED: the new block pose is applied as ONE undo step, the summary card shows it, undo restores the previous pose exactly', async () => {
  const h = makeHome();
  await mount(h);
  const start = startBlock(h);
  const moved: BlockPose = { dx: start.dx - 0.3, dz: start.dz + 0.02, yaw: start.yaw + deg(0.5) };
  blockAlign.override = () => movedResult(h, moved);
  expect(alignButton()).not.toBeNull();
  expect(alignButton().disabled).toBe(false);
  expect(alignButton().title).toBe('homes.placement.align.blockButtonTitle');
  expect(undoButton().disabled).toBe(true);
  await pressAlign();
  // The engine got the home, the current draft, the CURRENT block pose and the block's members.
  expect(blockAlign.calls).toHaveLength(1);
  const [input, draftArg, poseArg, membersArg] = blockAlign.calls[0] as [HomeDetail, PlacementDraft, BlockPose, BlockMember[]];
  expect(input).toBe(h);
  expect(poseArg.dx).toBeCloseTo(start.dx, 9);
  expect(poseArg.dz).toBeCloseTo(start.dz, 9);
  expect(draftArg).toEqual(startDraft(h));
  expect(membersArg.map((m) => m.id)).toEqual(['n1', 'n2']);
  // The card describes the committed result.
  expect(q('placement-align-computing')).toBeNull();
  expect(q('placement-align-summary')).not.toBeNull();
  expect(q('placement-align-summary')!.textContent).toContain('homes.placement.align.title');
  expect(q('placement-align-summary')!.textContent).toContain('homes.placement.align.scopeBlock');
  expect(q('placement-align-move-n1')).not.toBeNull();
  expect(q('placement-align-move-n2')).not.toBeNull();
  expect(q('placement-align-fixed')).not.toBeNull();
  expect(q('placement-align-count-crossings')).not.toBeNull();
  expect(q('placement-align-none')).toBeNull();
  expect(undoButton().disabled).toBe(false);
  expect(onDirty).toHaveBeenCalledWith(true);
  // Kaydet sends exactly the new pose, every member rigid.
  api.block.mockResolvedValue(savedHome(h));
  await click(saveButton());
  let got = rigidity(h, blockCall()[2]);
  expect(got.worst).toBeLessThan(1e-9);
  expect(got.block.dx).toBeCloseTo(moved.dx, 9);
  expect(got.block.dz).toBeCloseTo(moved.dz, 9);
  expect(angleDiff(got.block.yaw, moved.yaw)).toBeCloseTo(0, 9);
  // (a fresh panel for the undo half: the save closed the first)
  act(() => root?.unmount());
  host?.remove();
  api.block.mockReset();
  await mount(h);
  await pressAlign();
  expect(undoButton().disabled).toBe(false);
  await click(undoButton());
  expect(undoButton().disabled).toBe(true); // ONE step
  expect(q('placement-align-summary')).toBeNull(); // the card only describes the latest step
  api.block.mockResolvedValue(savedHome(h));
  await click(saveButton());
  got = rigidity(h, blockCall()[2]);
  expect(got.block.dx).toBeCloseTo(start.dx, 9);
  expect(got.block.dz).toBeCloseTo(start.dz, 9);
  expect(angleDiff(got.block.yaw, start.yaw)).toBeCloseTo(0, 9);
});

it.each([
  ['ALREADY_ALIGNED', 'blockAligned'],
  ['NOTHING_TO_ALIGN', 'blockNothing'],
  ['LIMIT', 'blockFar'],
  ['OVERLAPS', 'blockOverlaps'],
  ['UNSOLVABLE', 'blockGeneric'],
  ['GROUP_FIXED', 'blockGeneric'],
  ['UNCARRIED_MEMBERS', 'blockGeneric'],
  ['NOT_RIGID', 'blockGeneric'],
  ['NO_MEMBERS', 'blockGeneric'],
])('block align NONE (%s): one plain sentence, nothing changes', async (reason, key) => {
  const h = makeHome();
  await mount(h);
  blockAlign.override = () => ({ kind: 'NONE', reason });
  await pressAlign();
  expect(blockAlign.calls).toHaveLength(1);
  expect(q('placement-align-none')!.textContent).toBe(`homes.placement.align.${key}`);
  expect(q('placement-align-moves')).toBeNull();
  expect(undoButton().disabled).toBe(true);
  expect(onDirty).not.toHaveBeenCalledWith(true);
  // The block is where it was.
  api.block.mockResolvedValue(savedHome(h));
  await click(saveButton());
  const got = rigidity(h, blockCall()[2]);
  expect(got.block.dx).toBeCloseTo(startBlock(h).dx, 9);
  expect(got.block.dz).toBeCloseTo(startBlock(h).dz, 9);
});

it('block align NONE with residuals: the sentence stays and the same residual lines as the normal mode are listed under it', async () => {
  const h = makeHome();
  await mount(h);
  blockAlign.override = () => ({
    kind: 'NONE',
    reason: 'LIMIT',
    summary: {
      move: { spaceId: 'n1', dx: 0, dz: 0, dRotationDeg: 0 }, big: false, moves: [], fixedSpaceIds: ['a'],
      before: { crossings: 0, flagged: 0, overlaps: 0 }, after: { crossings: 0, flagged: 0, overlaps: 0 }, blocked: [],
      residual: [
        { pairKey: 'a:1|n1:1', spaceIds: ['a', 'n1'], wallIndexes: [1, 1], d: 0.4, reason: 'THICK' },
        { pairKey: 'a|n1', spaceIds: ['a', 'n1'], wallIndexes: null, d: null, reason: 'NESTED' },
      ],
    },
  });
  await pressAlign();
  expect(q('placement-align-none')!.textContent).toBe('homes.placement.align.blockFar');
  expect(q('placement-align-residual-THICK')!.textContent).toContain('homes.placement.align.');
  expect(q('placement-align-residual-NESTED')).not.toBeNull();
  expect(q('placement-align-moves')).toBeNull();
  expect(undoButton().disabled).toBe(true);
});

it('block align: the answer disappears with the next edit', async () => {
  const h = makeHome();
  await mount(h);
  blockAlign.override = () => ({ kind: 'NONE', reason: 'ALREADY_ALIGNED' });
  await pressAlign();
  expect(q('placement-align-none')).not.toBeNull();
  await press('ArrowRight');
  expect(q('placement-align-none')).toBeNull();
});

const withFakeTimers = async (body: () => Promise<void>) => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    await body();
  } finally {
    vi.useRealTimers();
  }
};
const runPendingTimers = async () => { await act(async () => { vi.advanceTimersByTime(5); }); };

it('block align runs after the press, not in the click: "Hesaplanıyor…" shows first and the edits wait', () => withFakeTimers(async () => {
  const h = makeHome();
  await mount(h);
  blockAlign.override = () => ({ kind: 'NONE', reason: 'ALREADY_ALIGNED' });
  await click(alignButton());
  expect(blockAlign.calls).toHaveLength(0);
  expect(q('placement-align-computing')).not.toBeNull();
  for (const id of ['placement-align', 'placement-undo', 'placement-rotate-left', 'placement-cancel', 'placement-save']) expect((q(id) as HTMLButtonElement).disabled, id).toBe(true);
  await runPendingTimers();
  expect(blockAlign.calls).toHaveLength(1);
  expect(q('placement-align-computing')).toBeNull();
  expect(alignButton().disabled).toBe(false);
}));

it('block align is cancelled, not applied, when the plan changed under the calculation', () => withFakeTimers(async () => {
  const h = makeHome();
  await mount(h);
  blockAlign.override = () => movedResult(h, { ...startBlock(h), dx: startBlock(h).dx - 1 });
  await click(alignButton());
  await rerender(makeHome({ updatedAt: 'u2' }));
  await runPendingTimers();
  expect(blockAlign.calls).toHaveLength(0);
  expect(q('placement-align-computing')).toBeNull();
  expect(q('placement-align-summary')).toBeNull();
  expect(q('placement-notice')!.textContent).toBe('homes.placement.align.cancelled');
  expect(undoButton().disabled).toBe(true);
}));

it('block align: the button is disabled while Kaydet is in flight', async () => {
  const h = makeHome();
  await mount(h);
  let release!: (v: HomeDetail) => void;
  api.block.mockReturnValue(new Promise<HomeDetail>((r) => { release = r; }));
  await click(saveButton());
  expect(api.block).toHaveBeenCalledTimes(1);
  expect(alignButton().disabled).toBe(true);
  await click(alignButton());
  expect(blockAlign.calls).toHaveLength(0);
  api.refetch.mockResolvedValue(savedHome(h));
  await act(async () => { release(savedHome(h)); });
});

it('outside block mode the button is the single-room one: it never asks for a block alignment', async () => {
  const h = makeHome();
  await mount(h, { blockKey: null });
  expect(alignButton()).not.toBeNull();
  expect(alignButton().title).toBe('homes.placement.align.buttonTitle');
  await pressAlign();
  expect(blockAlign.calls).toHaveLength(0);
  expect(q('placement-align-none')!.textContent).toBe('homes.placement.align.none');
});

it('block align with the real engine: a block 30 cm off the old rooms is pulled in as one rigid body, one undo step', async () => {
  const h = makeHome({ sessionRotation: 0 });
  await mount(h);
  for (let i = 0; i < 14; i++) await press('ArrowLeft', { shift: true });
  const nudged = startBlock(h).dx - 0.7;
  await pressAlign();
  expect(blockAlign.calls).toHaveLength(1);
  expect(q('placement-align-summary')).not.toBeNull();
  expect(q('placement-align-none')).toBeNull(); // it moved the block
  expect(q('placement-align-move-n1')).not.toBeNull();
  expect(q('placement-align-move-n2')).not.toBeNull();
  api.block.mockResolvedValue(savedHome(h));
  await click(saveButton());
  const got = rigidity(h, blockCall()[2]);
  expect(got.worst).toBeLessThan(1e-6); // still ONE rigid body
  expect(got.block.dx).toBeLessThan(nudged); // pulled towards the old rooms (to the left), by a few cm
  expect(nudged - got.block.dx).toBeLessThan(0.3);
  expect(Math.abs(angleDiff(got.block.yaw, startBlock(h).yaw))).toBeLessThan(deg(3) + 1e-9);
});
