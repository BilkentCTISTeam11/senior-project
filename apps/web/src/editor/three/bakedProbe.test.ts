import { describe, expect, it } from 'vitest';
import { BoxGeometry, type Material, Mesh, MeshPhysicalMaterial, MeshStandardMaterial, ShaderChunk, ShaderLib, UniformsUtils } from 'three';
import {
  BAKED_PROBE_ANCHORS,
  BAKED_PROBE_DIFFUSE_GLSL,
  BAKED_PROBE_PARS_GLSL,
  BAKED_PROBE_PROGRAM_KEY,
  BAKED_PROBE_PROJECT_LINE,
  BAKED_PROBE_SPECULAR_DEFINE,
  BAKED_PROBE_SPECULAR_KEY,
  type BakedProbeGate,
  bakedProbeUniforms,
  bindBakedProbe,
  hasBakedProbeHook,
  installBakedProbeHook,
  isBakedProbeBound,
  patchBakedProbeShader,
  unbindBakedProbe,
} from './bakedProbe';
import { EDGE_BAND_GLSL, EDGE_BAND_PROGRAM_KEY, applyEdgeBand } from './edgeBand';
import { GLASS_FRESNEL_GLSL, GLASS_FRESNEL_PROGRAM_KEY, applyGlassFresnel } from './glassMaterial';
import { RECESS_DISCARD_GLSL, RECESS_PROGRAM_KEY, createRecessState, installRecessMasks } from './recessMaterials';
import { LED_GLOW_PROGRAM_KEY, applyLedGlow } from './ledGlow';
import { LIFT_MASK_GLSL, LIFT_MASK_PROGRAM_KEY, applyInteriorLift } from './storageInteriorLight';

const gate = (over: Partial<BakedProbeGate> = {}): BakedProbeGate => ({
  specularOnly: false,
  volume: { position: [1, 1.5, 2], center: [1, 1.35, 2], halfExtents: [2, 1.35, 1.5], yaw: 0.25 },
  previousEnvMapIntensity: 1,
  ...over,
});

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

describe('S7-07b baked probe shader: three r186 anchors', () => {
  it('the anchors exist in three r186 (an upgrade that moves them fails here)', () => {
    const fragment = ShaderLib.physical.fragmentShader;
    expect(ShaderLib.standard.fragmentShader).toBe(fragment);
    expect(fragment.split(BAKED_PROBE_ANCHORS.lightsMaps)).toHaveLength(2);
    expect(fragment.split(BAKED_PROBE_ANCHORS.envmapPars)).toHaveLength(2);
    // The reflect anchor is unique in its chunk and the vector is in world space right after it.
    expect(ShaderChunk.envmap_physical_pars_fragment.split(BAKED_PROBE_ANCHORS.reflect)).toHaveLength(2);
    expect(ShaderChunk.envmap_physical_pars_fragment).toContain('textureCubeUV( envMap, envMapRotation * reflectVec, roughness )');
    // What the patch relies on: vViewPosition declared before the env pars, iblIrradiance from lights_fragment_maps, the
    // metalness field of the physical material struct.
    expect(fragment.indexOf('varying vec3 vViewPosition;')).toBeLessThan(fragment.indexOf(BAKED_PROBE_ANCHORS.envmapPars));
    expect(fragment.indexOf(BAKED_PROBE_ANCHORS.lightsMaps)).toBeLessThan(fragment.indexOf('#include <lights_fragment_end>'));
    expect(ShaderChunk.lights_fragment_maps).toContain('iblIrradiance += getIBLIrradiance( geometryNormal );');
    expect(ShaderChunk.lights_fragment_begin).toContain('vec3 iblIrradiance = vec3( 0.0 );');
    expect(ShaderChunk.lights_physical_fragment).toContain('material.metalness = metalnessFactor;');
    expect(ShaderChunk.lights_fragment_end).toContain('RE_IndirectSpecular( radiance, iblIrradiance');
  });

  it('patches the physical program: inlined chunk with the projection after the anchor, the diffuse reset after the maps', () => {
    const shader = { fragmentShader: ShaderLib.physical.fragmentShader };
    expect(patchBakedProbeShader(shader, { specularOnly: false })).toBe(true);
    const out = shader.fragmentShader;
    expect(out).not.toContain(BAKED_PROBE_ANCHORS.envmapPars);
    expect(out).toContain(BAKED_PROBE_PARS_GLSL);
    expect(out).toContain(`${BAKED_PROBE_ANCHORS.reflect}\n${BAKED_PROBE_PROJECT_LINE}`);
    expect(out.indexOf(BAKED_PROBE_PARS_GLSL)).toBeLessThan(out.indexOf(BAKED_PROBE_PROJECT_LINE));
    expect(out).toContain(`${BAKED_PROBE_ANCHORS.lightsMaps}\n${BAKED_PROBE_DIFFUSE_GLSL}`);
    expect(out).not.toContain(`#define ${BAKED_PROBE_SPECULAR_DEFINE}`);
    // S1: weighted by metalness only under the lightmap.
    expect(BAKED_PROBE_DIFFUSE_GLSL).toMatch(/#elif defined\( USE_LIGHTMAP \) && defined\( STANDARD \)\n\tiblIrradiance \*= material\.metalness;/);
    // S3/S4: the uniforms, the world position from vViewPosition, the guards and the clamp into the box.
    for (const name of ['bakedProbePos', 'bakedProbeBoxCenter', 'bakedProbeBoxHalf', 'bakedProbeYaw']) expect(out).toContain(`uniform ${name === 'bakedProbeYaw' ? 'float' : 'vec3'} ${name};`);
    expect(BAKED_PROBE_PARS_GLSL).toContain('cameraPosition + ( vec4( - vViewPosition, 0.0 ) * viewMatrix ).xyz');
    expect(BAKED_PROBE_PARS_GLSL).toContain('clamp( bakedProbeToBox( worldPos - bakedProbeBoxCenter, c, s ), - bakedProbeBoxHalf, bakedProbeBoxHalf )');
    expect(BAKED_PROBE_PARS_GLSL).not.toContain('return dirWorld;\n\tvec3 r');
    expect(BAKED_PROBE_PARS_GLSL).toContain('abs( r.x ) > 1.0e-5');
    // Applied twice it stays one patch.
    expect(patchBakedProbeShader(shader, { specularOnly: false })).toBe(true);
    expect(shader.fragmentShader).toBe(out);
  });

  it('specular-only (glass) adds its define; a program without the anchors is left alone', () => {
    const shader = { fragmentShader: ShaderLib.physical.fragmentShader };
    patchBakedProbeShader(shader, { specularOnly: true });
    expect(shader.fragmentShader.startsWith(`#define ${BAKED_PROBE_SPECULAR_DEFINE}\n`)).toBe(true);
    expect(BAKED_PROBE_DIFFUSE_GLSL).toMatch(/#if defined\( BAKED_PROBE_SPECULAR_ONLY \)\n\tiblIrradiance = vec3\( 0\.0 \);/);
    const odd = { fragmentShader: 'void main() {}' };
    expect(patchBakedProbeShader(odd, { specularOnly: false })).toBe(false);
    expect(odd.fragmentShader).toBe('void main() {}');
    const noAnchor = { fragmentShader: ShaderLib.physical.fragmentShader };
    expect(patchBakedProbeShader(noAnchor, { specularOnly: false }, 'vec3 nothing;')).toBe(false);
    expect(noAnchor.fragmentShader).toBe(ShaderLib.physical.fragmentShader);
  });
});

describe('S7-07b baked probe hook: gate, cache key, composition (§8 B2)', () => {
  it('generated source carries the patches only while bound', () => {
    const material = new MeshStandardMaterial();
    installBakedProbeHook(material);
    expect(compile(material).fragmentShader).toBe(ShaderLib.physical.fragmentShader);
    bindBakedProbe(material, gate());
    const bound = compile(material);
    expect(bound.fragmentShader).toContain(BAKED_PROBE_PROJECT_LINE);
    expect(bound.uniforms.bakedProbePos).toBe(bakedProbeUniforms(material).bakedProbePos);
    expect(bakedProbeUniforms(material).bakedProbeYaw.value).toBe(0.25);
    expect(bakedProbeUniforms(material).bakedProbeBoxHalf.value.toArray()).toEqual([2, 1.35, 1.5]);
    unbindBakedProbe(material);
    expect(compile(material).fragmentShader).toBe(ShaderLib.physical.fragmentShader);
    expect(isBakedProbeBound(material)).toBe(false);
  });

  it('the key is `previous|baked-probe-v1` only while bound, exactly the previous key otherwise', () => {
    const material = new MeshStandardMaterial();
    const previous = material.customProgramCacheKey();
    installBakedProbeHook(material);
    expect(material.customProgramCacheKey()).toBe(previous);
    const version = material.version;
    bindBakedProbe(material, gate());
    expect(material.version).toBeGreaterThan(version);
    expect(material.customProgramCacheKey()).toBe(`${previous}|${BAKED_PROBE_PROGRAM_KEY}`);
    // A rebind with another volume is a uniform update: same key, no needsUpdate.
    const boundVersion = material.version;
    bindBakedProbe(material, gate({ volume: { ...gate().volume, yaw: 1 } }));
    expect(material.version).toBe(boundVersion);
    expect(bakedProbeUniforms(material).bakedProbeYaw.value).toBe(1);
    unbindBakedProbe(material);
    expect(material.customProgramCacheKey()).toBe(previous);
    bindBakedProbe(material, gate({ specularOnly: true }));
    expect(material.customProgramCacheKey()).toBe(`${previous}|${BAKED_PROBE_PROGRAM_KEY}|${BAKED_PROBE_SPECULAR_KEY}`);
    expect(compile(material).fragmentShader).toContain(`#define ${BAKED_PROBE_SPECULAR_DEFINE}`);
  });

  it('installs once: a hook copied onto a clone gates on the clone and is not wrapped twice', () => {
    const source = new MeshStandardMaterial();
    installBakedProbeHook(source);
    const hook = source.onBeforeCompile;
    installBakedProbeHook(source);
    expect(source.onBeforeCompile).toBe(hook);
    // PlacedItemMesh carries own hooks over to its clones.
    const clone = source.clone();
    clone.onBeforeCompile = source.onBeforeCompile;
    clone.customProgramCacheKey = source.customProgramCacheKey;
    expect(hasBakedProbeHook(clone)).toBe(true);
    bindBakedProbe(clone, gate());
    expect(clone.onBeforeCompile).toBe(hook);
    expect(isBakedProbeBound(source)).toBe(false);
    expect(compile(source).fragmentShader).toBe(ShaderLib.physical.fragmentShader);
    const out = compile(clone).fragmentShader;
    expect(out.split(BAKED_PROBE_PROJECT_LINE)).toHaveLength(2);
  });

  const composed: { name: string; make: () => Material; key: string; glsl: string }[] = [
    {
      name: 'edge band',
      make: () => {
        const m = new MeshStandardMaterial();
        applyEdgeBand(m);
        return m;
      },
      key: EDGE_BAND_PROGRAM_KEY,
      glsl: EDGE_BAND_GLSL,
    },
    {
      name: 'glass Fresnel',
      make: () => {
        const m = new MeshStandardMaterial({ transparent: true, opacity: 0.3 });
        applyGlassFresnel(m, 0.3);
        return m;
      },
      key: GLASS_FRESNEL_PROGRAM_KEY,
      glsl: GLASS_FRESNEL_GLSL,
    },
    {
      name: 'recess',
      make: () => {
        const m = new MeshStandardMaterial();
        installRecessMasks(new Mesh(new BoxGeometry(1, 1, 1), m), createRecessState());
        return m;
      },
      key: RECESS_PROGRAM_KEY,
      glsl: RECESS_DISCARD_GLSL,
    },
    {
      name: 'LED glow',
      make: () => applyLedGlow(new MeshStandardMaterial()),
      key: LED_GLOW_PROGRAM_KEY,
      glsl: 'uGlowStrength',
    },
    {
      name: 'storage light',
      make: () => applyInteriorLift(new MeshStandardMaterial(), 0.5, false),
      key: LIFT_MASK_PROGRAM_KEY,
      glsl: LIFT_MASK_GLSL,
    },
  ];

  for (const { name, make, key, glsl } of composed) {
    it(`composes with the ${name} patch: its source edits survive and its key is kept`, () => {
      const material = make();
      const before = material.customProgramCacheKey();
      expect(before).toContain(key);
      const plain = compile(material);
      expect(plain.fragmentShader + plain.vertexShader).toContain(glsl);
      installBakedProbeHook(material);
      expect(material.customProgramCacheKey()).toBe(before);
      expect(compile(material).fragmentShader).toBe(plain.fragmentShader);
      bindBakedProbe(material, gate());
      expect(material.customProgramCacheKey()).toBe(`${before}|${BAKED_PROBE_PROGRAM_KEY}`);
      const bound = compile(material);
      expect(bound.fragmentShader + bound.vertexShader).toContain(glsl);
      expect(bound.vertexShader).toBe(plain.vertexShader);
      expect(bound.fragmentShader).toContain(BAKED_PROBE_PROJECT_LINE);
      expect(bound.fragmentShader).toContain(BAKED_PROBE_DIFFUSE_GLSL);
      for (const uniform of Object.keys(plain.uniforms)) expect(bound.uniforms[uniform]).toBeDefined();
      unbindBakedProbe(material);
      expect(material.customProgramCacheKey()).toBe(before);
    });
  }

  it('a patch installed after the probe wraps it: both keys and both edits, in either state', () => {
    const material = new MeshStandardMaterial();
    installBakedProbeHook(material);
    bindBakedProbe(material, gate());
    const boundKey = material.customProgramCacheKey();
    installRecessMasks(new Mesh(new BoxGeometry(1, 1, 1), material), createRecessState());
    expect(material.customProgramCacheKey()).toBe(`${boundKey}|${RECESS_PROGRAM_KEY}`);
    const bound = compile(material);
    expect(bound.fragmentShader).toContain(RECESS_DISCARD_GLSL);
    expect(bound.fragmentShader).toContain(BAKED_PROBE_PROJECT_LINE);
    unbindBakedProbe(material);
    expect(material.customProgramCacheKey()).toBe(`${new MeshStandardMaterial().customProgramCacheKey()}|${RECESS_PROGRAM_KEY}`);
    expect(compile(material).fragmentShader).not.toContain(BAKED_PROBE_PROJECT_LINE);
  });

  it('adds the probe uniforms to every compile, bound or not (three keeps the latest compile\'s map on a cached rebind)', () => {
    const material = new MeshStandardMaterial();
    installBakedProbeHook(material);
    const unbound = compile(material);
    expect(unbound.fragmentShader).not.toContain(BAKED_PROBE_PROJECT_LINE);
    expect(unbound.uniforms.bakedProbePos).toBe(bakedProbeUniforms(material).bakedProbePos);
    expect(unbound.uniforms.bakedProbeYaw).toBe(bakedProbeUniforms(material).bakedProbeYaw);
    // The map three keeps after an unbind recompile still carries the objects a later bind writes into.
    bindBakedProbe(material, gate({ volume: { ...gate().volume, yaw: 0.75 } }));
    expect((unbound.uniforms.bakedProbeYaw as { value: number }).value).toBe(0.75);
  });

  it('a later hook that wraps or replaces the probe hook gets the probe again on the next bind, with one key suffix and one patch', () => {
    const wrapped = new MeshStandardMaterial();
    bindBakedProbe(wrapped, gate());
    installRecessMasks(new Mesh(new BoxGeometry(1, 1, 1), wrapped), createRecessState());
    expect(hasBakedProbeHook(wrapped)).toBe(false);
    const wrappedKey = wrapped.customProgramCacheKey();
    const version = wrapped.version;
    bindBakedProbe(wrapped, gate());
    expect(hasBakedProbeHook(wrapped)).toBe(true);
    expect(wrapped.version).toBeGreaterThan(version);
    expect(wrapped.customProgramCacheKey()).toBe(wrappedKey);
    expect(wrapped.customProgramCacheKey().split(`|${BAKED_PROBE_PROGRAM_KEY}`)).toHaveLength(2);
    const out = compile(wrapped).fragmentShader;
    expect(out.split(BAKED_PROBE_PROJECT_LINE)).toHaveLength(2);
    expect(out).toContain(RECESS_DISCARD_GLSL);

    const replaced = new MeshStandardMaterial({ transparent: true, opacity: 0.3 });
    bindBakedProbe(replaced, gate({ specularOnly: true }));
    applyGlassFresnel(replaced, 0.3);
    expect(compile(replaced).fragmentShader).not.toContain(BAKED_PROBE_PROJECT_LINE);
    bindBakedProbe(replaced, gate({ specularOnly: true }));
    expect(replaced.customProgramCacheKey()).toBe(`${GLASS_FRESNEL_PROGRAM_KEY}|${BAKED_PROBE_PROGRAM_KEY}|${BAKED_PROBE_SPECULAR_KEY}`);
    const glass = compile(replaced).fragmentShader;
    expect(glass).toContain(BAKED_PROBE_PROJECT_LINE);
    expect(glass).toContain(GLASS_FRESNEL_GLSL);
  });

  it('works on a physical (transmissive) material too, and never touches userData', () => {
    const glass = new MeshPhysicalMaterial({ transmission: 1 });
    bindBakedProbe(glass, gate({ specularOnly: true }));
    expect(compile(glass).fragmentShader).toContain(BAKED_PROBE_PROJECT_LINE);
    expect(glass.userData).toEqual({});
    expect(isBakedProbeBound(glass.clone())).toBe(false);
  });
});
