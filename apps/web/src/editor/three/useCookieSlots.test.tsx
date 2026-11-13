// @vitest-environment jsdom
import {
  _roots,
  act,
  advance,
  createRoot,
  events,
  extend,
  type ReconcilerRoot,
} from '@react-three/fiber';
import { StrictMode, useEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { PerspectiveCamera } from 'three';
import { resetCookieSessionCap, useCookieSlots } from './useCookieSlots';

/**
 * CV2-20 20b review L5: the budget hook, driven frame by frame with a fake GL: a link failure injected through the program list, a lost context,
 * an unknown status, stale programs after a downgrade, programs that appear later, and the render-loop pause around `compileAsync`.
 */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
extend(THREE as never);

const SIZE = { width: 400, height: 400, top: 0, left: 0 };
const GL = { LINK_STATUS: 1, ACTIVE_UNIFORMS: 2, SAMPLER_2D: 10 };

interface Fake {
  status: Map<object, boolean | null>;
  samplers: Map<object, number>;
  programs: { id: number; program: object }[];
  lost: boolean;
  compile: { resolve: () => void; promise: Promise<void> } | null;
  compileCalls: number;
  extension: boolean;
}
let fake: Fake;
const addProgram = (status: boolean | null, samplers = 13) => {
  const program = {};
  fake.status.set(program, status);
  fake.samplers.set(program, samplers);
  fake.programs.push({ id: fake.programs.length + 1, program });
  return program;
};
const stubRenderer = (target: HTMLCanvasElement) => {
  const context = {
    ...GL,
    isContextLost: () => fake.lost,
    getProgramParameter: (program: object, name: number) =>
      name === GL.LINK_STATUS
        ? fake.lost
          ? null
          : fake.status.get(program)
        : name === GL.ACTIVE_UNIFORMS
          ? fake.samplers.get(program)
          : null,
    getActiveUniform: () => ({ type: GL.SAMPLER_2D, size: 1 }),
  };
  return {
    domElement: target,
    xr: {
      enabled: false,
      isPresenting: false,
      setAnimationLoop: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
    },
    shadowMap: { enabled: false, type: 0, needsUpdate: false },
    render: () => {},
    setSize: () => {},
    setPixelRatio: () => {},
    getPixelRatio: () => 1,
    dispose: () => {},
    capabilities: { maxTextures: 16 },
    info: {
      get programs() {
        return fake.programs;
      },
    },
    getContext: () => context,
    extensions: { has: (name: string) => fake.extension && name === 'KHR_parallel_shader_compile' },
    compileAsync: () => {
      fake.compileCalls += 1;
      return fake.compile!.promise;
    },
  };
};

let root: ReconcilerRoot<HTMLCanvasElement> | undefined;
let canvas: HTMLCanvasElement;
const seen = { k: -1 };
function Probe({ tier, armed }: { tier: 'desktop' | 'touch'; armed: boolean }) {
  const k = useCookieSlots(tier, armed);
  useEffect(() => {
    seen.k = k;
  }, [k]);
  return null;
}
async function mount(
  tier: 'desktop' | 'touch',
  armed: boolean,
  frameloop: 'demand' | 'always' | 'never' = 'demand',
  strict = false,
) {
  root = createRoot(canvas);
  await root.configure({
    gl: stubRenderer(canvas) as never,
    camera: new PerspectiveCamera(50, 1, 0.05, 200),
    size: SIZE,
    frameloop,
    events: (store) => ({ ...events(store), connect: () => {}, disconnect: () => {} }),
  });
  await act(async () =>
    root!.render(
      strict ? (
        <StrictMode>
          <Probe tier={tier} armed={armed} />
        </StrictMode>
      ) : (
        <Probe tier={tier} armed={armed} />
      ),
    ),
  );
}
const store = () => _roots.get(canvas)!.store;
const frames = async (count: number) => {
  for (let i = 0; i < count; i += 1) await act(async () => advance(performance.now() + i, true));
};
const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((res) => (resolve = res));
  return { promise, resolve };
};

beforeEach(() => {
  fake = {
    status: new Map(),
    samplers: new Map(),
    programs: [],
    lost: false,
    compile: null,
    compileCalls: 0,
    extension: false,
  };
  canvas = document.createElement('canvas');
  canvas.getBoundingClientRect = () =>
    ({ ...SIZE, x: 0, y: 0, right: SIZE.width, bottom: SIZE.height }) as DOMRect;
  resetCookieSessionCap();
  seen.k = -1;
});
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
});

describe('useCookieSlots', () => {
  it('not armed: no maps; armed: the table value (desktop 3, touch 2) from the first render', async () => {
    await mount('desktop', false);
    expect(seen.k).toBe(0);
    await act(async () => root!.unmount());
    root = undefined;
    await mount('desktop', true);
    expect(seen.k).toBe(3);
    await act(async () => root!.unmount());
    root = undefined;
    await mount('touch', true);
    expect(seen.k).toBe(2);
  });

  it('a program that failed to link drops the viewport to plain cones for good (injected through the program list)', async () => {
    await mount('desktop', true);
    addProgram(true);
    addProgram(false);
    await frames(2);
    expect(seen.k).toBe(0);
    // Sticky for the page: a new viewport starts without maps too.
    await act(async () => root!.unmount());
    root = undefined;
    await mount('desktop', true);
    expect(seen.k).toBe(0);
  });

  it('a link failure of a program that appears LATER is noticed too (the program count changed)', async () => {
    await mount('desktop', true);
    addProgram(true, 13);
    await frames(8);
    expect(seen.k).toBe(3);
    addProgram(false);
    await frames(2);
    expect(seen.k).toBe(0);
  });

  it('an unknown (null) status is neither a link nor a failure; a lost context is not a failure and nothing is measured', async () => {
    await mount('desktop', true);
    addProgram(null);
    await frames(8);
    expect(seen.k).toBe(3);
    fake.lost = true;
    addProgram(false);
    await frames(8);
    expect(seen.k).toBe(3);
    fake.lost = false;
    await frames(2);
    expect(seen.k).toBe(0); // the context is back and the failure is real
  });

  it('measures the heaviest program: one sampler too many for the spare units drops 3 to 2, and the stale programs do not cascade it down again', async () => {
    await mount('desktop', true);
    addProgram(true, 15); // base 12 + 3 maps: 16 - 12 - 2 = 2 maps allowed
    await frames(10);
    expect(seen.k).toBe(2);
    // The program of the old number stays in the list (stale); the new number is not measured against it.
    await frames(20);
    expect(seen.k).toBe(2);
    addProgram(true, 14); // a program of the new number: base 12 again, K = 2 is right
    await frames(10);
    expect(seen.k).toBe(2);
  });

  it('leaves the table value when the heaviest program leaves room (K0 = 11)', async () => {
    await mount('desktop', true);
    addProgram(true, 14);
    await frames(10);
    expect(seen.k).toBe(3);
  });
});

describe('arming later pauses the render loop around compileAsync (review M1)', () => {
  const loopNow = () => store().getState().frameloop;

  it('restores the loop it found once compileAsync resolves', async () => {
    fake.extension = true;
    fake.compile = deferred();
    await mount('touch', false, 'demand');
    await act(async () => root!.render(<Probe tier="touch" armed />));
    expect(seen.k).toBe(2);
    expect(fake.compileCalls).toBe(1);
    expect(loopNow()).toBe('never');
    await act(async () => fake.compile!.resolve());
    expect(loopNow()).toBe('demand');
  });

  it('without the parallel-compile extension nothing is paused (the compile cannot be hidden)', async () => {
    fake.extension = false;
    fake.compile = deferred();
    await mount('touch', false, 'demand');
    await act(async () => root!.render(<Probe tier="touch" armed />));
    expect(seen.k).toBe(2);
    expect(fake.compileCalls).toBe(0);
    expect(loopNow()).toBe('demand');
  });

  it('the first mount never pauses (it compiles under the loading screen)', async () => {
    fake.extension = true;
    fake.compile = deferred();
    await mount('touch', true, 'demand');
    expect(fake.compileCalls).toBe(0);
    expect(loopNow()).toBe('demand');
  });

  it('flags every material for update BEFORE compileAsync, so the warm-up builds the programs of the new light structure (review R3)', async () => {
    fake.extension = true;
    fake.compile = deferred();
    await mount('touch', false, 'demand');
    const material = new THREE.MeshStandardMaterial();
    store().getState().scene.add(new THREE.Mesh(new THREE.BoxGeometry(), material));
    const before = material.version;
    let versionAtCompile = -1;
    const compile = fake.compile;
    const renderer = store().getState().gl as unknown as { compileAsync: () => Promise<void> };
    renderer.compileAsync = () => {
      versionAtCompile = material.version;
      return compile.promise;
    };
    await act(async () => root!.render(<Probe tier="touch" armed />));
    expect(seen.k).toBe(2);
    expect(versionAtCompile).toBeGreaterThan(before);
  });

  it('a compile that rejects still resumes; an unmount while paused does not throw', async () => {
    fake.extension = true;
    let reject!: (e: unknown) => void;
    const promise = new Promise<void>((_, rej) => (reject = rej));
    fake.compile = { promise, resolve: () => {} };
    await mount('touch', false, 'demand');
    await act(async () => root!.render(<Probe tier="touch" armed />));
    expect(loopNow()).toBe('never');
    await act(async () => reject(new Error('compile failed')));
    expect(loopNow()).toBe('demand');
    // Unmount while a pause is pending: no store call after, no error.
    fake.compile = deferred();
    await act(async () => root!.render(<Probe tier="touch" armed={false} />));
    await act(async () => root!.unmount());
    root = undefined;
    fake.compile.resolve();
    await Promise.resolve();
  });
});

describe('a throwing compileAsync and a swap of programs (review R1, R2)', () => {
  const loopNow = () => store().getState().frameloop;

  it('a compileAsync that throws synchronously leaves the loop alone', async () => {
    fake.extension = true;
    fake.compile = null; // the stub then throws on use
    await mount('touch', false, 'demand');
    await act(async () => root!.render(<Probe tier="touch" armed />));
    expect(seen.k).toBe(2);
    expect(loopNow()).toBe('demand');
  });

  it('a swap of programs with the same count is noticed (the program ids are compared, not the count)', async () => {
    await mount('desktop', true);
    addProgram(true, 13);
    await frames(3);
    expect(seen.k).toBe(3);
    // One program replaced by another, count unchanged, and the new one failed to link.
    fake.programs.pop();
    addProgram(false);
    expect(fake.programs).toHaveLength(1);
    await frames(6);
    expect(seen.k).toBe(0);
  });
});
