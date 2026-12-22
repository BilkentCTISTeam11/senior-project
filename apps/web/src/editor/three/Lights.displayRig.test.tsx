// @vitest-environment jsdom
import { act, createRoot, events, extend, type ReconcilerRoot, _roots } from '@react-three/fiber';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { type AmbientLight, type DirectionalLight, type HemisphereLight, type Light, PerspectiveCamera } from 'three';
import { SceneDocumentSchema, emptyScene } from '@keyif/scene-schema';
import { sunAngles } from '@keyif/scene-engine';
import { useEditorStore } from '../editor.store';
import { loadScene, room } from '../recessTestKit';
import { Lights } from './Lights';
import { LightingContext } from './lampGlowGate';
import { PreviewDaylight, usePreviewDaylight } from './previewDaylight';
import { DISPLAY_GROUND_COLOR, DISPLAY_NIGHT_GROUND_COLOR, DISPLAY_NIGHT_SKY_COLOR, DISPLAY_SKY_COLOR, displayBaseLights, KEY_ELEVATION_MIN, KEY_ELEVATION_MAX, KEY_PER_EXTERIOR } from './displayRig';
import { useSkylightStatus } from './skylight/skylightStatus';

// S1-03a (replaces the LV-8g-2 skylight fill and LV-8f-4 designed-opening fill tests): the live view is lit by the display rig: a
// hemisphere + ambient base and one key directional light. No window, glazed door, designed opening or skylight adds a light.
vi.mock('../../lib/device', () => ({ isTouchFirst: () => false, deviceTier: () => 'desktop' }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
extend(THREE as never);

let root: ReconcilerRoot<HTMLCanvasElement> | undefined;
let canvas: HTMLCanvasElement;
let tier: 'touch' | 'desktop' = 'touch';

function Scene({ live }: { live: boolean }) {
  const scene = useEditorStore((s) => s.scene);
  const roomDoc = useEditorStore((s) => s.room);
  const products = useEditorStore((s) => s.products);
  const daylight = usePreviewDaylight(roomDoc, scene, products, null, live);
  return scene && roomDoc ? (
    <LightingContext.Provider value={live ? 'live' : 'placement'}>
      <PreviewDaylight.Provider value={daylight}>
        <Lights room={roomDoc} scene={scene} tier={tier} />
      </PreviewDaylight.Provider>
    </LightingContext.Provider>
  ) : null;
}
async function mount(sceneIn: ReturnType<typeof emptyScene>, roomIn = room, live = false) {
  loadScene(sceneIn, [], roomIn);
  root = createRoot(canvas);
  await root.configure({
    gl: {
      domElement: canvas,
      xr: { enabled: false, isPresenting: false, setAnimationLoop: () => {}, addEventListener: () => {}, removeEventListener: () => {} },
      shadowMap: { enabled: true, type: 0, needsUpdate: false },
      render: () => {},
      setSize: () => {},
      setPixelRatio: () => {},
      getPixelRatio: () => 1,
      dispose: () => {},
    } as never,
    camera: new PerspectiveCamera(),
    size: { width: 100, height: 100, top: 0, left: 0 },
    frameloop: 'never',
    events: (store) => ({ ...events(store), connect: () => {}, disconnect: () => {} }),
  });
  await act(async () => root!.render(<Scene live={live} />));
}
const lights = (): Light[] => {
  const out: Light[] = [];
  _roots.get(canvas)!.store.getState().scene.traverse((o) => {
    if ((o as Light).isLight) out.push(o as Light);
  });
  return out;
};
const of = <T extends Light>(test: (l: Light) => boolean) => lights().filter(test) as T[];
const sky = (id: string) => ({ id, kind: 'CEILING_OPENING', x: 3, z: 3, width: 1.5, depth: 1, wellDepth: 0.2, host: 'ROOF' });
const designedWindow = { id: 'wo', kind: 'WALL_OPENING', wallId: 'w0', type: 'WINDOW', along: 3, width: 1.2, height: 1.2, sillHeight: 0.9 };
const sceneWith = (list: unknown[]) => SceneDocumentSchema.parse({ ...emptyScene('r'), designZones: list });
const windowRoom = {
  ...room,
  walls: [{ id: 'w0' }, { id: 'w1' }, { id: 'w2' }, { id: 'w3' }],
  openings: [{ id: 'w', type: 'WINDOW', wallIndex: 0, offset: 1, width: 1, height: 1, sillHeight: 0.9 }],
} as typeof room;
const exterior = (over: object) => ({ ...emptyScene('r'), lighting: { preset: 'DAYLIGHT', exterior: { azimuth: 90, elevation: 20, intensity: 1, mode: 'SUN', ...over } } }) as never;

beforeEach(() => {
  canvas = document.createElement('canvas');
  tier = 'touch';
  useSkylightStatus.setState({ cutFailed: false });
  useEditorStore.setState({ ceilingExposure: null });
});
afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
});

describe('LV-10 daylight in live inspection', () => {
  it('respects the true sun elevation, Kelvin and window side, with no directional light through a closed room', async () => {
    await mount(exterior({ azimuth: 0, elevation: 15, colorTemp: 2700 }), windowRoom, true);
    const key = of<DirectionalLight>((l) => (l as DirectionalLight).isDirectionalLight)[0]!;
    expect(key.castShadow).toBe(true);
    expect(sunAngles(key.position.clone().sub(key.target.position).toArray()).elevation).toBeCloseTo(15, 4);
    const warm = key.color.r / key.color.b;
    const changeSun = async (azimuth: number) => act(async () => useEditorStore.setState((s) => ({
      scene: { ...s.scene!, lighting: (exterior({ azimuth, elevation: 15, colorTemp: 6500 }) as { lighting: never }).lighting },
    })));
    await changeSun(0);
    expect(key.intensity).toBeGreaterThan(0);
    expect(warm).toBeGreaterThan(3 * key.color.r / key.color.b);
    await changeSun(180);
    expect(key.intensity).toBe(0);
    expect(key.castShadow).toBe(false);
    await changeSun(0);
    await act(async () => useEditorStore.setState({ room: { ...windowRoom, openings: [] } }));
    expect(key.intensity).toBe(0);
  });

  it('a skylight cannot admit direct sun through a covered or uncut roof', async () => {
    await mount({ ...sceneWith([sky('roof')]), lighting: (exterior({ elevation: 75 }) as { lighting: never }).lighting },
      { ...windowRoom, openings: [] }, true);
    const key = of<DirectionalLight>((l) => (l as DirectionalLight).isDirectionalLight)[0]!;
    expect(key.intensity).toBeGreaterThan(0);
    await act(async () => useSkylightStatus.setState({ cutFailed: true }));
    expect(key.intensity).toBe(0);
    await act(async () => {
      useSkylightStatus.setState({ cutFailed: false });
      useEditorStore.setState({ ceilingExposure: 'COVERED' });
    });
    expect(key.intensity).toBe(0);
  });
});

describe('S1-03a display rig in placement', () => {
  it('no area light at all, whatever lets daylight in: a sealed room, a window, a designed window, a skylight', async () => {
    for (const [sceneIn, roomIn] of [
      [emptyScene('r'), room],
      [emptyScene('r'), windowRoom],
      [sceneWith([designedWindow]), windowRoom],
      [sceneWith([sky('s'), sky('t')]), windowRoom],
    ] as const) {
      for (const t of ['touch', 'desktop'] as const) {
        tier = t;
        canvas = document.createElement('canvas');
        await mount(sceneIn, roomIn);
        expect(of((l) => (l as THREE.RectAreaLight).isRectAreaLight)).toEqual([]);
        expect(of((l) => l.name === 'window-fill')).toEqual([]);
        await act(async () => root?.unmount());
        root = undefined;
      }
    }
  });

  it('one hemisphere (warm sky, warm near-white ground) and one ambient at the day budget; both halve at night', async () => {
    await mount(emptyScene('r'));
    const [hemi] = of<HemisphereLight>((l) => (l as HemisphereLight).isHemisphereLight);
    const [ambient] = of<AmbientLight>((l) => (l as AmbientLight).isAmbientLight);
    expect(of((l) => (l as HemisphereLight).isHemisphereLight)).toHaveLength(1);
    expect(of((l) => (l as AmbientLight).isAmbientLight)).toHaveLength(1);
    expect(hemi!.intensity).toBeCloseTo(displayBaseLights('SUN').hemisphere);
    expect(ambient!.intensity).toBeCloseTo(displayBaseLights('SUN').ambient);
    expect(hemi!.color.getHexString()).toBe(DISPLAY_SKY_COLOR.slice(1));
    expect(hemi!.groundColor.getHexString()).toBe(DISPLAY_GROUND_COLOR.slice(1));
    await act(async () => useEditorStore.setState((s) => ({ scene: { ...s.scene!, lighting: (exterior({ mode: 'MOON', intensity: 0.1 }) as { lighting: never }).lighting } })));
    // S1-03c: at night the base carries the warm tint, its intensities raised by the tint's gain (same luminance budget, half the day's).
    const night = displayBaseLights('MOON');
    expect(hemi!.intensity).toBeCloseTo(night.hemisphere * night.gain);
    expect(ambient!.intensity).toBeCloseTo(night.ambient * night.gain);
    expect(night.gain).toBeGreaterThan(1);
    expect(hemi!.color.getHexString()).toBe(DISPLAY_NIGHT_SKY_COLOR.slice(1));
    expect(hemi!.groundColor.getHexString()).toBe(DISPLAY_NIGHT_GROUND_COLOR.slice(1));
    expect(ambient!.color.getHexString()).toBe(DISPLAY_NIGHT_SKY_COLOR.slice(1));
  });

  it('one shadow-casting key: the sun handle\'s azimuth, elevation clamped to 40…60°, 1024 on touch and 2048 on desktop', async () => {
    for (const [t, size] of [['touch', 1024], ['desktop', 2048]] as const) {
      tier = t;
      canvas = document.createElement('canvas');
      await mount(exterior({ azimuth: 90, elevation: 10 }));
      const keys = of<DirectionalLight>((l) => (l as DirectionalLight).isDirectionalLight);
      expect(keys).toHaveLength(1);
      const key = keys[0]!;
      expect(key.castShadow).toBe(true);
      expect(key.shadow.mapSize.x).toBe(size);
      const dir = key.position.clone().sub(key.target.position);
      const angles = sunAngles([dir.x, dir.y, dir.z]);
      expect(angles.azimuth).toBeCloseTo(90, 4);
      expect(angles.elevation).toBeCloseTo(KEY_ELEVATION_MIN, 4);
      expect(key.intensity).toBeCloseTo(KEY_PER_EXTERIOR);
      await act(async () => useEditorStore.setState((s) => ({ scene: { ...s.scene!, lighting: (exterior({ azimuth: 200, elevation: 85 }) as { lighting: never }).lighting } })));
      const high = key.position.clone().sub(key.target.position);
      expect(sunAngles([high.x, high.y, high.z]).elevation).toBeCloseTo(KEY_ELEVATION_MAX, 4);
      // Only the key (and the fixture slots' fixed casters, retired in 03b) cast; never a light the room's openings add.
      expect(of((l) => l.castShadow && (l as DirectionalLight).isDirectionalLight)).toHaveLength(1);
      await act(async () => root?.unmount());
      root = undefined;
    }
  });
});
