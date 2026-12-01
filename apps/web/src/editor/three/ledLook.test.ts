import { describe, expect, it } from 'vitest';
import { AdditiveBlending } from 'three';
import { LED_LOOK, LED_WASH_OPACITY, LED_WASH_TEXELS, builtInLedOn, createLedMaterial, createLedWashMaterial, ledWashGradient, ledWashOpacity, setLedOn } from './ledLook';
import * as storageLight from './storageInteriorLight';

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
    setLedOn(m, false);
    expect(m.emissiveIntensity).toBe(0);
    setLedOn(m, true);
    expect(m.emissiveIntensity).toBe(LED_LOOK.intensity);
  });

  it('the wash: one shared 1 x 64 gradient, bright at the strip, black at the far end; additive, opacity in userData.base', () => {
    const g = ledWashGradient();
    expect(ledWashGradient()).toBe(g);
    expect(g.image.width).toBe(1);
    expect(g.image.height).toBe(LED_WASH_TEXELS);
    const data = g.image.data as Uint8Array;
    expect(data[0]).toBe(255);
    expect(data[(LED_WASH_TEXELS - 1) * 4]).toBe(0);
    for (let j = 1; j < LED_WASH_TEXELS; j++) expect(data[j * 4]!).toBeLessThanOrEqual(data[(j - 1) * 4]!);
    const w = createLedWashMaterial(0.6);
    expect(w.blending).toBe(AdditiveBlending);
    expect(w.depthWrite).toBe(false);
    expect(w.map).toBe(g);
    expect(w.opacity).toBe(0.6);
    expect(w.userData).toEqual({ base: 0.6, ledWash: true });
    w.dispose();
  });
});
