import { describe, expect, it } from 'vitest';
import { AdditiveBlending, Color } from 'three';
import { LED_LOOK, LED_WASH_OPACITY, LED_WASH_TEXELS, LED_WASH_TEXELS_U, builtInLedOn, createLedMaterial, createLedWashMaterial, LED_WASH_COLOUR, ledWashGradient, ledWashOpacity, setLedOn, setLedWashScale } from './ledLook';
import * as storageLight from './storageInteriorLight';
import { fixtureGlowBase, setFixtureGlowGain } from './fixtureEmission';

describe('CV3-10-2 ledLook', () => {
  it('the storage strip look is unchanged (same numbers, same name) and re-exported from storageInteriorLight', () => {
    expect(LED_LOOK).toEqual({ color: '#fff6e6', emissive: '#ffe0b0', intensity: 2.2, roughness: 0.35 });
    expect(storageLight.LED_LOOK).toBe(LED_LOOK);
    expect(storageLight.createLedMaterial).toBe(createLedMaterial);
    const m = createLedMaterial();
    expect(m.name).toBe('storage-led');
    expect(m.emissive.getHexString()).toBe('ffe0b0');
    expect(m.emissiveIntensity).toBe(2.2);
    expect(m.roughness).toBe(0.35);
    expect(m.metalness).toBe(0);
    m.dispose();
  });

  it('ledWashOpacity table: day 0.25, evening / dim / night 0.6', () => {
    expect(ledWashOpacity('DAYLIGHT', 'SUN')).toBe(0.25);
    expect(ledWashOpacity('DAYLIGHT', undefined)).toBe(0.25);
    expect(ledWashOpacity(undefined, undefined)).toBe(LED_WASH_OPACITY.day);
    expect(ledWashOpacity('COOL_WHITE', 'SUN')).toBe(0.25);
    expect(ledWashOpacity('WARM_EVENING', 'SUN')).toBe(0.6);
    expect(ledWashOpacity('DIM', 'SUN')).toBe(0.6);
    expect(ledWashOpacity('DAYLIGHT', 'MOON')).toBe(0.6);
    expect(ledWashOpacity('COOL_WHITE', 'MOON')).toBe(LED_WASH_OPACITY.night);
  });

  it('the switch: absent = on; off darkens the strip, on restores the look', () => {
    expect(builtInLedOn(undefined)).toBe(true);
    expect(builtInLedOn({})).toBe(true);
    expect(builtInLedOn({ builtInLedOn: true })).toBe(true);
    expect(builtInLedOn({ builtInLedOn: false })).toBe(false);
    const m = createLedMaterial('wall-led');
    setLedOn(m, false, true);
    expect(m.emissiveIntensity).toBe(0);
    setLedOn(m, true, true);
    expect(m.emissiveIntensity).toBe(LED_LOOK.intensity);
  });

  it('S7-07d: the strip glows only while a bake is applied; the switch intensity is recorded ungated and never takes the glow gain', () => {
    const m = createLedMaterial();
    setLedOn(m, true, false);
    expect(m.emissiveIntensity).toBe(0);
    expect(fixtureGlowBase(m)).toBe(LED_LOOK.intensity);
    setLedOn(m, true, true);
    expect(m.emissiveIntensity).toBe(LED_LOOK.intensity);
    expect(setFixtureGlowGain(m, 3)).toBe(false);
    expect(m.emissiveIntensity).toBe(LED_LOOK.intensity);
    setLedOn(m, false, true);
    expect(m.emissiveIntensity).toBe(0);
    expect(fixtureGlowBase(m)).toBe(0);
    // The emissive colour (the look) never changes with the switch or the gate.
    expect(m.emissive.getHexString()).toBe(new Color(LED_LOOK.emissive).getHexString());
    m.dispose();
  });

  it('S7-07d: the wash at scale 0 (before a bake) adds nothing: black additive colour, opacity and colour write untouched', () => {
    const wash = createLedWashMaterial(0.6);
    setLedWashScale(wash, 0);
    expect(wash.color.getHex()).toBe(0);
    expect(wash.opacity).toBe(0.6);
    expect(wash.colorWrite).toBe(true);
    // Review 2: fog never tints the black (scale 0) wash: the additive quad stays exactly nothing.
    expect(wash.fog).toBe(false);
    setLedWashScale(wash, 1);
    expect(wash.color.equals(new Color(LED_WASH_COLOUR))).toBe(true);
    wash.dispose();
  });

  it('the wash: one shared 32 x 64 gradient, bright at the strip, black at the far end and at both sides; additive, opacity in userData.base', () => {
    const g = ledWashGradient();
    expect(ledWashGradient()).toBe(g);
    expect(g.image.width).toBe(LED_WASH_TEXELS_U);
    expect(g.image.height).toBe(LED_WASH_TEXELS);
    const data = g.image.data as Uint8Array;
    const at = (u: number, v: number) => data[(v * LED_WASH_TEXELS_U + u) * 4]!;
    const mid = LED_WASH_TEXELS_U / 2;
    expect(at(mid, 0)).toBe(255);
    expect(at(mid, LED_WASH_TEXELS - 1)).toBe(0);
    expect(at(0, 0)).toBe(0);
    expect(at(LED_WASH_TEXELS_U - 1, 0)).toBe(0);
    for (let j = 1; j < LED_WASH_TEXELS; j++) expect(at(mid, j)).toBeLessThanOrEqual(at(mid, j - 1));
    const w = createLedWashMaterial(0.6);
    expect(w.blending).toBe(AdditiveBlending);
    expect(w.depthWrite).toBe(false);
    expect(w.map).toBe(g);
    expect(w.opacity).toBe(0.6);
    expect(w.userData).toEqual({ base: 0.6, ledWash: true });
    w.dispose();
  });

  it('S7-07c (D13): the wash colour follows the baked overlay scale; the opacity (fades) is untouched', () => {
    const wash = createLedWashMaterial(0.6);
    const full = new Color(LED_WASH_COLOUR);
    expect(wash.color.equals(full)).toBe(true);
    setLedWashScale(wash, 0.3);
    expect(wash.color.r).toBeCloseTo(full.r * 0.3, 9);
    expect(wash.color.g).toBeCloseTo(full.g * 0.3, 9);
    expect(wash.color.b).toBeCloseTo(full.b * 0.3, 9);
    expect(wash.opacity).toBe(0.6);
    expect(wash.userData.base).toBe(0.6);
    // Never brighter than the look, never compounded: back to 1 restores it exactly.
    setLedWashScale(wash, 1.6);
    expect(wash.color.equals(full)).toBe(true);
    setLedWashScale(wash, 0.5);
    setLedWashScale(wash, 0.5);
    expect(wash.color.r).toBeCloseTo(full.r * 0.5, 9);
    setLedWashScale(wash, Number.NaN);
    expect(wash.color.equals(full)).toBe(true);
    wash.dispose();
  });
});
