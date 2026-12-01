import { describe, expect, it } from 'vitest';
import { Box3, MeshStandardMaterial, ShaderLib, Texture, Vector3 } from 'three';
import { INTERIOR_LIFT, LED_LOOK, LIFT_MASK_PROGRAM_KEY, applyInteriorLift, createLedMaterial, interiorLiftIntensity, setLiftShell } from './storageInteriorLight';
import { toRenderMaterial, type MaterialContext } from '../render/renderMaterials';
import { VARIANTS, slotOfVariant, variantOf } from './storageMeshes';

describe('CV3-09r-6 open interior lift', () => {
  it('is stronger for a dark carcass and raised by the LED option', () => {
    expect(interiorLiftIntensity(1, false)).toBeCloseTo(INTERIOR_LIFT.min);
    expect(interiorLiftIntensity(0, false)).toBeCloseTo(INTERIOR_LIFT.max);
    expect(interiorLiftIntensity(0.1, false)).toBeGreaterThan(interiorLiftIntensity(0.8, false));
    expect(interiorLiftIntensity(0.5, true) - interiorLiftIntensity(0.5, false)).toBeCloseTo(INTERIOR_LIFT.led);
    expect(interiorLiftIntensity(-1, false)).toBeCloseTo(INTERIOR_LIFT.max);
  });

  it('glows with the material colour, or with its grain map, and is tagged for the Render view', () => {
    const flat = applyInteriorLift(new MeshStandardMaterial({ color: '#3a2a20' }), 0.05, false);
    expect(flat.emissive.getHex()).toBe(flat.color.getHex());
    expect(flat.emissiveIntensity).toBeCloseTo(interiorLiftIntensity(0.05, false));
    expect(flat.userData.interiorLift).toBe(true);
    const map = new Texture();
    const wood = applyInteriorLift(new MeshStandardMaterial({ map }), 0.3, true);
    expect(wood.emissiveMap).toBe(map);
    expect(wood.emissive.getHex()).toBe(0xffffff);
  });

  it('LED strips are their own variant (metal slot geometry) with a warm emissive material', () => {
    expect(VARIANTS).toContain('led');
    expect(variantOf({ role: 'LED_STRIP', slot: 'metal' })).toBe('led');
    expect(variantOf({ role: 'HANGING_RAIL', slot: 'metal' })).toBe('metal');
    expect(slotOfVariant('led')).toBe('metal');
    const led = createLedMaterial();
    expect(led.emissiveIntensity).toBe(LED_LOOK.intensity);
    expect(led.emissive.getHex()).not.toBe(0);
    led.dispose();
  });

  it('the Render view drops the lift (the tracer lights the cavity) but keeps the LED glow', () => {
    const ctx = (): MaterialContext => ({ meshName: 'cabinet-carcass', noGlass: false, unsupported: [], stats: { converted: 0, basic: 0, glass: 0, highlightsCleared: 0, restored: 0, metalsRestored: 0 } });
    const lifted = toRenderMaterial(applyInteriorLift(new MeshStandardMaterial({ color: '#222222' }), 0.02, true), ctx()) as MeshStandardMaterial;
    expect(lifted.emissiveIntensity).toBe(0);
    const led = toRenderMaterial(createLedMaterial(), ctx()) as MeshStandardMaterial;
    expect(led.emissiveIntensity).toBe(LED_LOOK.intensity);
  });

  it('masks the outward faces on the module box (outer sides stay unlit) and keeps the earlier compile hook', () => {
    const material = new MeshStandardMaterial({ color: '#222222' });
    let earlier = 0;
    material.onBeforeCompile = () => void earlier++;
    material.customProgramCacheKey = () => 'edge';
    applyInteriorLift(material, 0.1, false);
    expect(material.customProgramCacheKey()).toBe(`edge|${LIFT_MASK_PROGRAM_KEY}`);
    const shader = { vertexShader: ShaderLib.physical.vertexShader, fragmentShader: ShaderLib.physical.fragmentShader, uniforms: {} as Record<string, { value: unknown }> };
    material.onBeforeCompile(shader as never, undefined as never);
    expect(earlier).toBe(1);
    expect(shader.vertexShader).toContain('vLiftPos = transformed;');
    expect(shader.fragmentShader).toContain('totalEmissiveRadiance = vec3( 0.0 )');
    setLiftShell(material, new Box3(new Vector3(-0.5, 0, -0.3), new Vector3(0.5, 2, 0.3)));
    expect((shader.uniforms.uLiftMin!.value as Vector3).toArray()).toEqual([-0.5, 0, -0.3]);
    expect((shader.uniforms.uLiftMax!.value as Vector3).toArray()).toEqual([0.5, 2, 0.3]);
  });
});
