import { describe, expect, it } from 'vitest';
import { LightOpticSchema } from '@keyif/scene-schema';
import { SPOT_PENUMBRA } from './lighting';
import {
  BEAM_MAX_DEG,
  BEAM_MIN_DEG,
  effectiveLook,
  FLUX_BOOST_MAX,
  FLUX_BOOST_MIN,
  fluxBoost,
  LEGACY_SPOT_PENUMBRA,
  legacyHalfAngleDeg,
  OPTIC_TRANSMISSION,
  spotOptics,
  storedLookKey,
  OVAL_PENUMBRA,
  WASH_PENUMBRA,
} from './spotOptics';
import { LIGHT_SPEC_BY_PRODUCT_ID } from './lightSpecs';
import { SPOT_ASSET_BY_PRODUCT_ID } from './defaultSpotProduct';

const deg = (rad: number) => (rad * 180) / Math.PI;
const rad = (d: number) => (d * Math.PI) / 180;

describe('fluxBoost (spec 6.2)', () => {
  it('is exactly 1 at the legacy 50 degree half-angle', () => {
    expect(fluxBoost(rad(50))).toBe(1);
  });

  it('is clamped to 0.7 .. 3', () => {
    expect(fluxBoost(rad(5))).toBe(FLUX_BOOST_MAX);
    expect(fluxBoost(0)).toBe(FLUX_BOOST_MAX);
    expect(fluxBoost(rad(75))).toBe(FLUX_BOOST_MIN);
  });

  it('follows the square root of the solid-angle ratio between the clamps', () => {
    const a = rad(18);
    expect(fluxBoost(a)).toBeCloseTo(Math.sqrt((1 - Math.cos(rad(50))) / (1 - Math.cos(a))), 12);
    expect(fluxBoost(rad(30))).toBeGreaterThan(fluxBoost(rad(40)));
  });
});

describe('spotOptics (spec 6.1)', () => {
  it('CLEAR 100 degrees is the legacy cone: half-angle 50, penumbra 0.25, gain exactly 1, no cookie', () => {
    const o = spotOptics({ beamDeg: 100, optic: 'CLEAR' });
    expect(o.angle).toBe(rad(50));
    expect(o.penumbra).toBe(0.25);
    expect(o.gain).toBe(1);
    expect(o.cookie).toBe('none');
  });

  it('CLEAR 36 degrees: half-angle 18, penumbra 0.2, a 14.6 cd spot (6 x 0.9 x gain) within 1 %', () => {
    const o = spotOptics({ beamDeg: 36, optic: 'CLEAR' });
    expect(deg(o.angle)).toBeCloseTo(18, 9);
    expect(o.penumbra).toBe(0.2);
    expect(6 * 0.9 * o.gain).toBeGreaterThan(14.6 * 0.99);
    expect(6 * 0.9 * o.gain).toBeLessThan(14.6 * 1.01);
  });

  it('the tight-beam edge applies up to 40 degrees only', () => {
    expect(spotOptics({ beamDeg: 40, optic: 'CLEAR' }).penumbra).toBe(0.2);
    expect(spotOptics({ beamDeg: 41, optic: 'CLEAR' }).penumbra).toBe(0.25);
  });

  it('OPAL: half-angle 1.25 h capped at 75, penumbra 0.75, 20 % transmission loss', () => {
    const o = spotOptics({ beamDeg: 100, optic: 'OPAL' });
    expect(deg(o.angle)).toBeCloseTo(62.5, 9);
    expect(o.penumbra).toBe(0.75);
    expect(o.gain).toBeCloseTo(0.8 * fluxBoost(rad(62.5)), 12);
    expect(deg(spotOptics({ beamDeg: 140, optic: 'OPAL' }).angle)).toBeCloseTo(75, 9);
  });

  it('SPREAD: half-angle 1.6 h capped at 75, penumbra 0.5, transmission 0.9', () => {
    const o = spotOptics({ beamDeg: 36, optic: 'SPREAD' });
    expect(deg(o.angle)).toBeCloseTo(28.8, 9);
    expect(o.penumbra).toBe(0.5);
    expect(o.gain).toBeCloseTo(0.9 * fluxBoost(rad(28.8)), 12);
    expect(deg(spotOptics({ beamDeg: 100, optic: 'SPREAD' }).angle)).toBeCloseTo(75, 9);
  });

  it('HONEYCOMB: half-angle 0.9 h, a hard 0.06 edge, transmission 0.7', () => {
    const o = spotOptics({ beamDeg: 60, optic: 'HONEYCOMB' });
    expect(deg(o.angle)).toBeCloseTo(27, 9);
    expect(o.penumbra).toBe(0.06);
    expect(o.gain).toBeCloseTo(0.7 * fluxBoost(rad(27)), 12);
  });

  it('OVAL and WASH carry their cookie; WASH takes the half-angle of the geometry clamped to 30..60', () => {
    const oval = spotOptics({ beamDeg: 60, optic: 'OVAL' });
    expect(oval.cookie).toBe('oval');
    expect(oval.penumbra).toBe(OVAL_PENUMBRA); // the cookie draws the soft edge
    expect(deg(oval.angle)).toBeCloseTo(30, 9);
    expect(oval.gain).toBeCloseTo(0.85 * fluxBoost(rad(30)), 12);
    const wash = (halfAngleDeg?: number) =>
      spotOptics({
        beamDeg: 100,
        optic: 'WASH',
        ...(halfAngleDeg === undefined ? {} : { wash: { halfAngleDeg } }),
      });
    expect(wash().cookie).toBe('wash');
    expect(wash().penumbra).toBe(WASH_PENUMBRA);
    expect(deg(wash(45.2).angle)).toBeCloseTo(45.2, 9);
    expect(deg(wash(10).angle)).toBeCloseTo(30, 9);
    expect(deg(wash(89).angle)).toBeCloseTo(60, 9);
    expect(wash(45.2).gain).toBeCloseTo(2 * fluxBoost(rad(45.2)), 12);
  });

  it('clamps the beam to 10..150 and the half-angle to 5..75; a non-finite beam is the legacy 100', () => {
    expect(deg(spotOptics({ beamDeg: 2, optic: 'CLEAR' }).angle)).toBeCloseTo(BEAM_MIN_DEG / 2, 9);
    expect(deg(spotOptics({ beamDeg: 500, optic: 'CLEAR' }).angle)).toBeCloseTo(
      BEAM_MAX_DEG / 2,
      9,
    );
    expect(spotOptics({ beamDeg: Number.NaN, optic: 'CLEAR' })).toEqual(
      spotOptics({ beamDeg: 100, optic: 'CLEAR' }),
    );
  });

  it('has a transmission for every optic', () => {
    for (const optic of LightOpticSchema.options)
      expect(OPTIC_TRANSMISSION[optic]).toBeGreaterThan(0);
  });

  it('mirrors the renderer default penumbra', () => {
    expect(LEGACY_SPOT_PENUMBRA).toBe(SPOT_PENUMBRA);
  });
});

describe('storedLookKey (spec 14.6)', () => {
  it('a legacy entry and an explicit CLEAR 100 degree entry with the same colour share a key', () => {
    expect(storedLookKey(undefined, '#ffb16e')).toBe(storedLookKey({ beam: 100 }, '#ffb16e'));
    expect(storedLookKey({ angle: 30 }, '#ffb16e')).toBe(storedLookKey({ beam: 60 }, '#ffb16e'));
    expect(storedLookKey({}, '#ffb16e')).toBe(storedLookKey(undefined, '#ffb16e'));
  });

  it('differs by beam, optic, cookie and colour', () => {
    const base = storedLookKey({ beam: 36 }, '#ffb16e');
    expect(storedLookKey({ beam: 60 }, '#ffb16e')).not.toBe(base);
    expect(storedLookKey({ beam: 36, optic: 'OPAL' }, '#ffb16e')).not.toBe(base);
    expect(storedLookKey({ beam: 36, optic: 'OVAL' }, '#ffb16e')).not.toBe(base);
    expect(storedLookKey({ beam: 36 }, '#ffffff')).not.toBe(base);
  });

  it('a legacy half-angle uses its own 10..90 clamp, as the renderer does', () => {
    expect(legacyHalfAngleDeg(undefined)).toBe(50);
    expect(legacyHalfAngleDeg(5)).toBe(10);
    expect(legacyHalfAngleDeg(120)).toBe(90);
  });
});

describe('effectiveLook (spec 6.5)', () => {
  const slim = Object.entries(SPOT_ASSET_BY_PRODUCT_ID).find(([, a]) => a === 'spot-slim-100')![0];
  const deep = Object.entries(SPOT_ASSET_BY_PRODUCT_ID).find(([, a]) => a === 'spot-recd-75')![0];

  it('keeps a beam that is one of the product options and an accepted optic', () => {
    expect(effectiveLook(slim, { beam: 36, optic: 'HONEYCOMB' })).toEqual({
      beam: 36,
      optic: 'HONEYCOMB',
    });
  });

  it('ignores a beam outside the options and an optic the product does not accept', () => {
    expect(effectiveLook(slim, { beam: 45 })).toEqual({});
    expect(effectiveLook(deep, { optic: 'OPAL' })).toEqual({});
    expect(effectiveLook(deep, { optic: 'HONEYCOMB' })).toEqual({});
    expect(effectiveLook(deep, { beam: 100 })).toEqual({});
  });

  it('a product without a spec takes any beam and no accessory', () => {
    expect(effectiveLook('some-other-spot', { beam: 45, optic: 'OPAL' })).toEqual({ beam: 45 });
  });

  it('every spec lists its own beam and no CLEAR accessory', () => {
    for (const spec of Object.values(LIGHT_SPEC_BY_PRODUCT_ID)) {
      expect(spec.beamOptions).toContain(spec.beamDeg);
      expect((spec.accepts as readonly string[]).includes('CLEAR')).toBe(false);
    }
  });
});
