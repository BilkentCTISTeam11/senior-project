// @vitest-environment jsdom
import { act, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PerspectiveCamera } from 'three';
import { newEditHistory } from '@keyif/scene-engine';
import type { RaisedArea } from '@keyif/scene-schema';
import type { ThreeEvent } from '@react-three/fiber';
import type * as ReactI18next from 'react-i18next';
import { useAreaEdit, resetAreaEditForTests } from '../areaEdit.store';
import { useAreaHighlight } from '../areaHighlight.store';
import { useEditorStore } from '../editor.store';
import { listDraftFromRoom, parseLists } from '../sheets/areaListDraft';
import { roomWith } from './areaEditTestKit';
import { planRoomFrom } from './areaEditDraft';
import { AreaEditHandles3D, HandleDisc } from './AreaEditHandles3D';
import { AreaEditToolbar3D } from './AreaEditToolbar3D';
import type { SourceHandle } from './handleSource';

const mocks = vi.hoisted(() => ({ camera: null as unknown, gl: { domElement: { clientHeight: 600, getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }) } } }));
vi.mock('@react-three/fiber', () => ({
  useFrame: () => undefined,
  useThree: (select?: (state: unknown) => unknown) => {
    const state = { camera: mocks.camera, gl: mocks.gl, get: () => state };
    return select ? select(state) : state;
  },
}));
vi.mock('@react-three/drei', () => ({ Html: () => null }));
vi.mock('react-i18next', async (original) => ({
  ...(await original<typeof ReactI18next>()),
  useTranslation: () => ({ t: (key: string, o?: Record<string, unknown>) => (o ? `${key}|${JSON.stringify(o)}` : key), i18n: { language: 'tr' } }),
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const A: RaisedArea = { id: 'a', x: 1, z: 1, width: 1.5, depth: 1, elevation: 0.2 };
let root: Root;
let host: HTMLDivElement;
const render = (el: ReactElement) => act(() => root.render(el));
const handleGroups = () => [...host.querySelectorAll('group[name^="area-handle-"]')];

function seed() {
  const room = roomWith([A]);
  resetAreaEditForTests();
  useAreaHighlight.getState().clear();
  const draft = listDraftFromRoom(room);
  useAreaEdit.setState({ owner: Symbol('t'), history: newEditHistory(draft), editing: true });
  const parsed = parseLists(draft, room.floorPolygon);
  if (!parsed.ok) throw new Error('seed');
  useAreaEdit.getState().publish(planRoomFrom(room, room.floorPolygon, room.ceilingHeight, parsed), parsed);
}

beforeEach(() => {
  mocks.camera = new PerspectiveCamera(50, 800 / 600, 0.1, 100);
  seed();
  useEditorStore.setState({ cameraMode: 'TOP_3D', readOnly: false });
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  vi.spyOn(console, 'error').mockImplementation(() => undefined); // R3F intrinsics are inert DOM elements here
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  resetAreaEditForTests();
  useEditorStore.setState({ cameraMode: 'ORBIT' });
});

describe('LV-8b step 4: AreaEditHandles3D gating', () => {
  it('renders nothing until Düzenle is on AND a zone is selected', () => {
    render(<AreaEditHandles3D />);
    expect(handleGroups()).toHaveLength(0);
    act(() => useAreaEdit.getState().setEdit3d(true));
    expect(handleGroups()).toHaveLength(0);
    act(() => useAreaEdit.getState().select({ kind: 'raised', id: 'a' }));
    expect(handleGroups()).toHaveLength(8);
  });

  it('the list row selection (highlight store) selects the zone in 3D', () => {
    render(<AreaEditHandles3D />);
    act(() => useAreaEdit.getState().setEdit3d(true));
    act(() => useAreaHighlight.getState().select('a'));
    expect(useAreaEdit.getState().selected).toEqual({ kind: 'raised', id: 'a' });
    expect(handleGroups()).toHaveLength(8);
  });

  it('only the 3D camera modes that offer it (ORBIT, TOP_3D, DOLLHOUSE); a gesture is dropped when they stop', () => {
    act(() => {
      useAreaEdit.getState().setEdit3d(true);
      useAreaEdit.getState().select({ kind: 'raised', id: 'a' });
    });
    render(<AreaEditHandles3D />);
    expect(handleGroups()).toHaveLength(8);
    act(() => void useAreaEdit.getState().beginGesture({ kind: 'raised', areaId: 'a', handle: { type: 'corner', index: 0 } }));
    act(() => useEditorStore.setState({ cameraMode: 'ELEVATION' }));
    expect(handleGroups()).toHaveLength(0);
    expect(useAreaEdit.getState().gesture).toBeNull();
    act(() => useEditorStore.setState({ cameraMode: 'DOLLHOUSE' }));
    expect(handleGroups()).toHaveLength(8);
  });

  it('read-only editors get no handles', () => {
    act(() => {
      useAreaEdit.getState().setEdit3d(true);
      useAreaEdit.getState().select({ kind: 'raised', id: 'a' });
      useEditorStore.setState({ readOnly: true });
    });
    render(<AreaEditHandles3D />);
    expect(handleGroups()).toHaveLength(0);
  });
});

describe('LV-8b step 4: one handle disc', () => {
  it('the hit disc is the only pointer target; its press reaches onPress with the handle', () => {
    const handle: SourceHandle = { key: 'corner:0', handle: { type: 'corner', index: 0 }, point: [1, 1], elevation: 0.2, role: 'point' };
    const onPress = vi.fn();
    const tree = HandleDisc({ handle, onPress, register: vi.fn() }) as ReactElement<{ position: number[]; children: ReactElement<{ name?: string; onPointerDown?: (e: ThreeEvent<PointerEvent>) => void; raycast?: unknown }>[] }>;
    expect(tree.props.position).toEqual([1, 0.2, 1]);
    const [hit, ring, dot] = tree.props.children;
    expect(hit!.props.name).toBe('area-handle-hit');
    expect(typeof hit!.props.onPointerDown).toBe('function');
    // the drawn parts never take a ray
    expect(typeof ring!.props.raycast).toBe('function');
    expect(typeof dot!.props.raycast).toBe('function');
    const e = { pointerId: 3 } as unknown as ThreeEvent<PointerEvent>;
    hit!.props.onPointerDown!(e);
    expect(onPress).toHaveBeenCalledWith(handle, e);
  });
});

describe('LV-8b step 4: the 3D Düzenle button', () => {
  it('flag off (default): nothing is rendered, the toggle does not exist', () => {
    render(<AreaEditToolbar3D />);
    expect(host.querySelector('[data-testid="area-edit-3d-toggle"]')).toBeNull();
  });

  it('flag on: offered in 3D modes while the list draft exists; Düzenle flies to TOP_3D and toggles; hidden in other modes', () => {
    vi.stubEnv('VITE_AREA_EDIT', '1');
    vi.stubEnv('VITE_AREA_EDIT_3D', '1');
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    useEditorStore.setState({ cameraMode: 'ORBIT' });
    render(<AreaEditToolbar3D />);
    const toggle = () => host.querySelector<HTMLButtonElement>('[data-testid="area-edit-3d-toggle"]')!;
    expect(toggle().getAttribute('aria-pressed')).toBe('false');
    act(() => toggle().click());
    expect(useAreaEdit.getState().edit3d).toBe(true);
    expect(useEditorStore.getState().cameraMode).toBe('TOP_3D');
    expect(toggle().getAttribute('aria-pressed')).toBe('true');
    expect(host.querySelector('[data-testid="area-edit-3d-hint"]')?.textContent).toContain('select3dHint');
    act(() => useAreaEdit.getState().setLowAngle3d(true));
    expect(host.querySelector('[data-testid="area-edit-3d-hint"]')?.textContent).toContain('lookDown');
    act(() => useEditorStore.setState({ cameraMode: 'ELEVATION' }));
    expect(host.querySelector('[data-testid="area-edit-3d-toggle"]')).toBeNull();
    vi.unstubAllGlobals();
  });

  it('prefers-reduced-motion: Düzenle does not fly the camera', () => {
    vi.stubEnv('VITE_AREA_EDIT', '1');
    vi.stubEnv('VITE_AREA_EDIT_3D', '1');
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    useEditorStore.setState({ cameraMode: 'ORBIT' });
    render(<AreaEditToolbar3D />);
    act(() => host.querySelector<HTMLButtonElement>('[data-testid="area-edit-3d-toggle"]')!.click());
    expect(useEditorStore.getState().cameraMode).toBe('ORBIT');
    vi.unstubAllGlobals();
  });
});
