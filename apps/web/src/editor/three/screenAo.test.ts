import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BoxGeometry,
  DataTexture,
  type Material,
  Mesh,
  MeshBasicMaterial,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  Object3D,
  PerspectiveCamera,
  ShaderChunk,
  ShaderLib,
  UniformsUtils,
  type WebGLRenderer,
} from 'three';
import {
  SCREEN_AO_ANCHOR,
  SCREEN_AO_APPLY_GLSL,
  SCREEN_AO_FLOOR,
  SCREEN_AO_MAIN_ANCHOR,
  SCREEN_AO_MAX_PIXELS,
  SCREEN_AO_PARS_GLSL,
  SCREEN_AO_PROGRAM_KEY,
  SCREEN_AO_WHITE,
  ScreenAoPerfGuard,
  type ScreenAoActivation,
  _resetScreenAoSession,
  closeScreenAoGate,
  disableScreenAoForSession,
  hasScreenAoHook,
  hiddenFromScreenAoPrePass,
  installScreenAoHook,
  installScreenAoHooksIn,
  isScreenAoTarget,
  onScreenAoSessionChange,
  patchScreenAoShader,
  prepareScreenAoHooks,
  registerScreenAoProducer,
  renderLiveFrame,
  retainScreenAoHooks,
  screenAoActive,
  screenAoDisabledByQuery,
  screenAoHooksWanted,
  screenAoProducerActive,
  screenAoProducerOwner,
  screenAoSessionDisabled,
  screenAoSettings,
  screenAoSize,
  screenAoTargetsOf,
  screenAoUniforms,
  writeScreenAoFrame,
} from './screenAo';
import { installBakedProbeHook } from './bakedProbe';

/** What three hands `onBeforeCompile` for a standard material (includes still unresolved). */
const compile = (material: Material) => {
  const shader = {
    vertexShader: ShaderLib.physical.vertexShader,
    fragmentShader: ShaderLib.physical.fragmentShader,
    uniforms: UniformsUtils.clone(ShaderLib.physical.uniforms) as Record<string, { value: unknown }>,
  };
  material.onBeforeCompile(shader as never, null as never);
  return shader;
};

const mesh = (material: Material | Material[]) => new Mesh(new BoxGeometry(), material);

afterEach(() => {
  closeScreenAoGate();
  _resetScreenAoSession();
});

describe('S7-07e screen AO shader: three r186 anchors', () => {
  it('the anchors exist once in the physical program and the indirect terms are declared before the apply point', () => {
    const fragment = ShaderLib.physical.fragmentShader;
    expect(ShaderLib.standard.fragmentShader).toBe(fragment);
    expect(fragment.split(SCREEN_AO_ANCHOR)).toHaveLength(2);
    expect(fragment.split(SCREEN_AO_MAIN_ANCHOR)).toHaveLength(2);
    // aomap_fragment runs after lights_fragment_end, where reflectedLight's indirect terms are complete.
    expect(fragment.indexOf('#include <lights_fragment_end>')).toBeLessThan(fragment.indexOf(SCREEN_AO_ANCHOR));
    expect(ShaderChunk.lights_physical_pars_fragment).toContain('float computeSpecularOcclusion(');
    expect(ShaderChunk.aomap_fragment).toContain('reflectedLight.indirectDiffuse *= ambientOcclusion;');
  });

  it('patches once: pars before main, apply after the anchor; a second patch is a no-op', () => {
    const shader = { fragmentShader: ShaderLib.physical.fragmentShader };
    expect(patchScreenAoShader(shader)).toBe(true);
    const once = shader.fragmentShader;
    expect(once).toContain(`${SCREEN_AO_PARS_GLSL}${SCREEN_AO_MAIN_ANCHOR}`);
    expect(once).toContain(`${SCREEN_AO_ANCHOR}\n${SCREEN_AO_APPLY_GLSL}`);
    expect(patchScreenAoShader(shader)).toBe(true);
    expect(shader.fragmentShader).toBe(once);
  });

  it('leaves a source with a missing or repeated anchor untouched', () => {
    const missing = { fragmentShader: 'void main() { gl_FragColor = vec4(1.0); }' };
    expect(patchScreenAoShader(missing)).toBe(false);
    expect(missing.fragmentShader).toBe('void main() { gl_FragColor = vec4(1.0); }');
    const repeated = { fragmentShader: `void main() {\n${SCREEN_AO_ANCHOR}\n${SCREEN_AO_ANCHOR}\n}` };
    expect(patchScreenAoShader(repeated)).toBe(false);
  });

  it('the apply block is scoped, gated by intensity, floored and touches only indirect terms', () => {
    expect(SCREEN_AO_APPLY_GLSL.trim().split('\n')[1]?.trim()).toBe('{');
    expect(SCREEN_AO_APPLY_GLSL).toContain('screenAoIntensity > 0.0');
    expect(SCREEN_AO_APPLY_GLSL).toContain(String(SCREEN_AO_FLOOR));
    expect(SCREEN_AO_APPLY_GLSL).toContain('reflectedLight.indirectDiffuse');
    expect(SCREEN_AO_APPLY_GLSL).toContain('reflectedLight.indirectSpecular');
    expect(SCREEN_AO_APPLY_GLSL).not.toMatch(/\.directDiffuse/);
    expect(SCREEN_AO_APPLY_GLSL).not.toMatch(/\.directSpecular/);
    for (const name of ['screenAoMap', 'screenAoDepth', 'screenAoMapSize', 'screenAoBufferSize', 'screenAoIntensity', 'screenAoNear', 'screenAoFar']) {
      expect(SCREEN_AO_PARS_GLSL).toContain(name);
    }
  });
});

describe('S7-07e screen AO hook', () => {
  it('patches a target, assigns the uniforms on every compile and adds the key suffix once', () => {
    const material = new MeshStandardMaterial();
    const baseKey = material.customProgramCacheKey();
    expect(installScreenAoHook(material)).toBe(true);
    expect(installScreenAoHook(material)).toBe(false);
    expect(hasScreenAoHook(material)).toBe(true);
    expect(isScreenAoTarget(material)).toBe(true);
    const first = compile(material);
    expect(first.fragmentShader).toContain(SCREEN_AO_APPLY_GLSL);
    expect(first.uniforms.screenAoIntensity).toBe(screenAoUniforms.screenAoIntensity);
    const second = compile(material);
    expect(second.uniforms.screenAoMap).toBe(screenAoUniforms.screenAoMap);
    const key = material.customProgramCacheKey();
    expect(key).not.toBe(baseKey);
    expect(key.split(`|${SCREEN_AO_PROGRAM_KEY}`)).toHaveLength(2);
  });

  it('a clone carries the hook but is not a target, so it compiles unpatched with the original key', () => {
    const material = new MeshStandardMaterial();
    installScreenAoHook(material);
    const clone = material.clone();
    expect(isScreenAoTarget(clone)).toBe(false);
    expect(compile(clone).fragmentShader).not.toContain(SCREEN_AO_APPLY_GLSL);
    expect(clone.customProgramCacheKey()).not.toContain(SCREEN_AO_PROGRAM_KEY);
  });

  it('composes with the baked probe hook in both orders', () => {
    for (const order of ['ao-first', 'probe-first'] as const) {
      const material = new MeshStandardMaterial();
      if (order === 'ao-first') {
        installScreenAoHook(material);
        installBakedProbeHook(material);
      } else {
        installBakedProbeHook(material);
        installScreenAoHook(material);
      }
      const out = compile(material).fragmentShader;
      expect(out.split(SCREEN_AO_APPLY_GLSL)).toHaveLength(2);
      expect(material.customProgramCacheKey().split(`|${SCREEN_AO_PROGRAM_KEY}`)).toHaveLength(2);
    }
  });
});

describe('S7-07e screen AO classification', () => {
  it('targets standard and physical materials, never basic, glass, cutouts or shades', () => {
    expect(screenAoTargetsOf(mesh(new MeshStandardMaterial()))).toHaveLength(1);
    expect(screenAoTargetsOf(mesh(new MeshPhysicalMaterial()))).toHaveLength(1);
    expect(screenAoTargetsOf(mesh(new MeshBasicMaterial()))).toHaveLength(0);
    expect(screenAoTargetsOf(mesh(new MeshPhysicalMaterial({ transmission: 1 })))).toHaveLength(0);
    expect(screenAoTargetsOf(mesh(new MeshStandardMaterial({ alphaTest: 0.5 })))).toHaveLength(0);
    expect(screenAoTargetsOf(mesh(new MeshStandardMaterial({ transparent: true, opacity: 0.3 })))).toHaveLength(0);
    expect(screenAoTargetsOf(mesh(new MeshStandardMaterial({ depthWrite: false })))).toHaveLength(0);
    const shade = mesh(new MeshStandardMaterial());
    shade.userData.renderShade = true;
    expect(screenAoTargetsOf(shade)).toHaveLength(0);
    const placeholder = mesh(new MeshStandardMaterial());
    placeholder.userData.renderPlaceholder = 'loading';
    expect(screenAoTargetsOf(placeholder)).toHaveLength(0);
  });

  it('a wall faded live still receives (resting opacity) but leaves the pre-pass, so it is never darkened from a missing depth', () => {
    const material = new MeshStandardMaterial({ transparent: true, opacity: 0.2 });
    material.userData.renderRest = { opacity: 1 };
    const wall = mesh(material);
    expect(screenAoTargetsOf(wall)).toHaveLength(1);
    expect(hiddenFromScreenAoPrePass(wall)).toBe(true);
    material.opacity = 1;
    expect(hiddenFromScreenAoPrePass(wall)).toBe(false);
  });

  it('every receiving mesh is drawn in the pre-pass when at rest', () => {
    const cases = [
      new MeshStandardMaterial(),
      new MeshPhysicalMaterial(),
      new MeshPhysicalMaterial({ transmission: 1 }),
      new MeshStandardMaterial({ transparent: true, opacity: 0.6 }),
      new MeshStandardMaterial({ alphaTest: 0.2 }),
    ];
    for (const material of cases) {
      const m = mesh(material);
      if (screenAoTargetsOf(m).length > 0) expect(hiddenFromScreenAoPrePass(m)).toBe(false);
    }
  });

  it('installs under a root once per material and skips render-excluded subtrees', () => {
    const root = new Object3D();
    const a = mesh(new MeshStandardMaterial());
    const excluded = new Object3D();
    excluded.userData.render = 'exclude';
    const b = mesh(new MeshStandardMaterial());
    excluded.add(b);
    root.add(a, excluded);
    const installed = installScreenAoHooksIn(root);
    expect(isScreenAoTarget(a.material as Material)).toBe(true);
    expect(isScreenAoTarget(b.material as Material)).toBe(false);
    expect(installed).toBe(1);
    expect(installScreenAoHooksIn(root)).toBe(0);
    a.material = new MeshStandardMaterial();
    expect(installScreenAoHooksIn(root)).toBe(1);
  });

  it('prepares hooks before a compile only while a canvas retains them', () => {
    const root = new Object3D();
    root.add(mesh(new MeshStandardMaterial()));
    expect(prepareScreenAoHooks(root)).toBe(0);
    const release = retainScreenAoHooks();
    expect(prepareScreenAoHooks(root)).toBe(1);
    release();
    release();
    const other = new Object3D();
    other.add(mesh(new MeshStandardMaterial()));
    expect(prepareScreenAoHooks(other)).toBe(0);
  });
});

describe('S7-07e screen AO gate, settings and activation', () => {
  it('writes a frame and closes back to white maps with intensity 0', () => {
    const map = new DataTexture();
    const depth = new DataTexture();
    writeScreenAoFrame({ map, depth, mapWidth: 960, mapHeight: 540, bufferWidth: 1920, bufferHeight: 1080, near: 0.05, far: 60, intensity: 2 });
    expect(screenAoUniforms.screenAoMap.value).toBe(map);
    expect(screenAoUniforms.screenAoDepth.value).toBe(depth);
    expect(screenAoUniforms.screenAoMapSize.value.toArray()).toEqual([960, 540]);
    expect(screenAoUniforms.screenAoBufferSize.value.toArray()).toEqual([1920, 1080]);
    expect(screenAoUniforms.screenAoIntensity.value).toBe(1);
    closeScreenAoGate();
    expect(screenAoUniforms.screenAoIntensity.value).toBe(0);
    expect(screenAoUniforms.screenAoMap.value).toBe(SCREEN_AO_WHITE);
    expect(screenAoUniforms.screenAoDepth.value).toBe(SCREEN_AO_WHITE);
  });

  it('uses a short radius and half strength after a bake', () => {
    expect(screenAoSettings(false).radius).toBeGreaterThan(screenAoSettings(true).radius);
    expect(screenAoSettings(true).radius).toBeGreaterThanOrEqual(0.06);
    expect(screenAoSettings(true).radius).toBeLessThanOrEqual(0.08);
    expect(screenAoSettings(true).intensity).toBeLessThan(screenAoSettings(false).intensity);
  });

  it('sizes the AO target at 0.75 × CSS pixels, capped at 1.5 MP with the aspect kept', () => {
    expect(screenAoSize(1280, 720)).toEqual({ width: 960, height: 540 });
    const qhd = screenAoSize(2560, 1440);
    expect(qhd.width * qhd.height).toBeLessThanOrEqual(SCREEN_AO_MAX_PIXELS);
    expect(qhd.width / qhd.height).toBeCloseTo(16 / 9, 2);
    const uhd = screenAoSize(3840, 2160);
    expect(uhd.width * uhd.height).toBeLessThanOrEqual(SCREEN_AO_MAX_PIXELS);
    expect(screenAoSize(0, 0)).toEqual({ width: 1, height: 1 });
  });

  it('is active only on desktop walkthrough with a running perspective loop and nothing switched off', () => {
    const on: ScreenAoActivation = {
      tier: 'desktop',
      mode: 'WALKTHROUGH',
      perspective: true,
      loopPaused: false,
      disabledByQuery: false,
      halfFloatTargets: true,
      sessionDisabled: false,
      contextLost: false,
    };
    expect(screenAoActive(on)).toBe(true);
    const offs: Partial<ScreenAoActivation>[] = [
      { tier: 'touch' },
      { mode: 'ORBIT' },
      { perspective: false },
      { loopPaused: true },
      { disabledByQuery: true },
      { halfFloatTargets: false },
      { sessionDisabled: true },
      { contextLost: true },
    ];
    for (const off of offs) expect(screenAoActive({ ...on, ...off })).toBe(false);
    expect(screenAoHooksWanted('desktop', true, false)).toBe(true);
    expect(screenAoHooksWanted('touch', true, false)).toBe(false);
    expect(screenAoHooksWanted('desktop', false, false)).toBe(false);
    expect(screenAoDisabledByQuery('?ao=0')).toBe(true);
    expect(screenAoDisabledByQuery('?ao=1')).toBe(false);
    expect(screenAoDisabledByQuery('')).toBe(false);
  });

  it('a session switch-off closes the gate and notifies listeners', () => {
    const listener = vi.fn();
    const off = onScreenAoSessionChange(listener);
    writeScreenAoFrame({ map: new DataTexture(), depth: new DataTexture(), mapWidth: 1, mapHeight: 1, bufferWidth: 1, bufferHeight: 1, near: 0.1, far: 10, intensity: 1 });
    disableScreenAoForSession('test');
    expect(screenAoSessionDisabled()).toBe(true);
    expect(screenAoUniforms.screenAoIntensity.value).toBe(0);
    expect(listener).toHaveBeenCalled();
    off();
  });
});

describe('S7-07e screen AO perf guard', () => {
  const run = (guard: ScreenAoPerfGuard, intervalMs: number, durationMs: number, from = 0) => {
    let tripped = false;
    for (let t = from; t <= from + durationMs; t += intervalMs) if (guard.frame(t)) tripped = true;
    return tripped;
  };

  it('trips after two slow windows at 30 ms frames and never at 16 ms', () => {
    const slow = new ScreenAoPerfGuard();
    slow.start(0);
    expect(run(slow, 30, 3000)).toBe(false);
    expect(run(slow, 30, 3000, 3030)).toBe(true);
    expect(slow.tripped).toBe(true);
    const fast = new ScreenAoPerfGuard();
    fast.start(0);
    expect(run(fast, 16, 20_000)).toBe(false);
  });

  it('ignores warm-up, hidden frames and long gaps (tab switches)', () => {
    const guard = new ScreenAoPerfGuard();
    guard.start(0);
    // Slow frames inside the warm-up, then only hidden or gap frames: nothing counts.
    expect(run(guard, 40, 900)).toBe(false);
    for (let t = 1000; t < 10_000; t += 40) expect(guard.frame(t, true)).toBe(false);
    for (let t = 10_000; t < 40_000; t += 400) expect(guard.frame(t)).toBe(false);
    expect(guard.tripped).toBe(false);
  });
});

describe('S7-07e screen AO producer and live frame', () => {
  const gl = () => {
    const calls: string[] = [];
    return {
      calls,
      renderer: {
        setRenderTarget: (target: unknown) => calls.push(`target:${target === null ? 'screen' : 'other'}`),
        render: () => calls.push('render'),
      } as unknown as WebGLRenderer,
    };
  };

  it('renders the AO producer first, then the scene to the screen', () => {
    const { calls, renderer } = gl();
    const owner = {};
    const unregister = registerScreenAoProducer(() => calls.push('produce'), owner);
    expect(unregister).not.toBeNull();
    expect(screenAoProducerActive()).toBe(true);
    expect(screenAoProducerOwner()).toBe(owner);
    renderLiveFrame(renderer, new Object3D(), new PerspectiveCamera());
    expect(calls).toEqual(['produce', 'target:screen', 'render']);
    unregister?.();
    expect(screenAoProducerActive()).toBe(false);
  });

  it('allows one producer at a time and renders plainly without one', () => {
    const first = registerScreenAoProducer(() => undefined);
    expect(registerScreenAoProducer(() => undefined)).toBeNull();
    first?.();
    const { calls, renderer } = gl();
    renderLiveFrame(renderer, new Object3D(), new PerspectiveCamera());
    expect(calls).toEqual(['target:screen', 'render']);
  });
});
