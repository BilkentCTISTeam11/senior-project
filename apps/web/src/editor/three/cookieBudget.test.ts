import { describe, expect, it } from 'vitest';
import {
  ASSUMED_BASE_SAMPLERS,
  COOKIE_SLOTS_TABLE,
  COOKIE_SPARE_UNITS,
  cookieSlotsAfterMeasure,
  cookieSlotsFor,
  linkStatusOf,
} from './cookieBudget';

describe('cookieSlotsFor (spec 14.3: min(table, maxTextures - samplers - 2 spare))', () => {
  it('the measured table: touch 2, desktop 3', () => {
    expect(COOKIE_SLOTS_TABLE).toEqual({ touch: 2, desktop: 3 });
    expect(COOKIE_SPARE_UNITS).toBe(2);
    expect(ASSUMED_BASE_SAMPLERS).toBe(11);
  });

  it('a 16-unit Apple GPU gets the table values (16 - 11 - 2 = 3)', () => {
    expect(cookieSlotsFor({ tier: 'touch', maxTextures: 16 })).toBe(2);
    expect(cookieSlotsFor({ tier: 'desktop', maxTextures: 16 })).toBe(3);
  });

  it('a roomier GPU never exceeds the table; a tighter one gets fewer, down to none', () => {
    expect(cookieSlotsFor({ tier: 'desktop', maxTextures: 32 })).toBe(3);
    expect(cookieSlotsFor({ tier: 'desktop', maxTextures: 15 })).toBe(2);
    expect(cookieSlotsFor({ tier: 'touch', maxTextures: 14 })).toBe(1);
    expect(cookieSlotsFor({ tier: 'touch', maxTextures: 13 })).toBe(0);
    expect(cookieSlotsFor({ tier: 'desktop', maxTextures: 8 })).toBe(0);
    expect(cookieSlotsFor({ tier: 'desktop', maxTextures: Number.NaN })).toBe(0);
  });

  it('uses the measured sampler count of the heaviest program instead of the assumed one', () => {
    expect(cookieSlotsFor({ tier: 'desktop', maxTextures: 16, baseSamplers: 12 })).toBe(2);
    expect(cookieSlotsFor({ tier: 'desktop', maxTextures: 16, baseSamplers: 9 })).toBe(3);
  });
});

describe('cookieSlotsAfterMeasure', () => {
  const measured = (maxSamplers: number, linkFailures = 0) => ({
    programs: 20,
    linkFailures,
    maxSamplers,
  });

  it('keeps the mounted maps when the heaviest program leaves room (K0 = 11, K2 = 13)', () => {
    expect(
      cookieSlotsAfterMeasure({
        tier: 'touch',
        maxTextures: 16,
        mounted: 2,
        measurement: measured(13),
      }),
    ).toBe(2);
    expect(
      cookieSlotsAfterMeasure({
        tier: 'desktop',
        maxTextures: 16,
        mounted: 3,
        measurement: measured(14),
      }),
    ).toBe(3);
  });

  it('reduces them when the programs are heavier than assumed (one more map in a material: 12 + K)', () => {
    expect(
      cookieSlotsAfterMeasure({
        tier: 'desktop',
        maxTextures: 16,
        mounted: 3,
        measurement: measured(15),
      }),
    ).toBe(2);
    expect(
      cookieSlotsAfterMeasure({
        tier: 'touch',
        maxTextures: 16,
        mounted: 2,
        measurement: measured(15),
      }),
    ).toBe(1);
  });

  it('a program that failed to link means no maps at all (plain cones)', () => {
    expect(
      cookieSlotsAfterMeasure({
        tier: 'desktop',
        maxTextures: 16,
        mounted: 3,
        measurement: measured(14, 1),
      }),
    ).toBe(0);
  });

  it('never asks for more than was mounted', () => {
    expect(
      cookieSlotsAfterMeasure({
        tier: 'desktop',
        maxTextures: 32,
        mounted: 2,
        measurement: measured(13),
      }),
    ).toBe(2);
  });
});

describe('linkStatusOf (review R2: the cheap per-change check)', () => {
  const rig = (statuses: (boolean | null)[], lost = false) => {
    let uniformReads = 0;
    const programs = statuses.map((status, index) => ({
      id: 10 + index,
      program: { status } as unknown as WebGLProgram,
    }));
    const gl = {
      LINK_STATUS: 1,
      isContextLost: () => lost,
      getProgramParameter: (program: { status: boolean | null }, name: number) => {
        if (name !== 1) uniformReads += 1;
        return program.status;
      },
      getActiveUniform: () => {
        uniformReads += 1;
        return null;
      },
    };
    return {
      renderer: { getContext: () => gl as never, info: { programs } },
      uniformReads: () => uniformReads,
    };
  };

  it('counts failures and unknowns without reading a single uniform (no sampler counting)', () => {
    const { renderer, uniformReads } = rig([true, false, null, true]);
    expect(linkStatusOf(renderer)).toEqual({
      programs: 4,
      linkFailures: 1,
      unknown: 1,
      key: '10,11,12,13',
    });
    expect(uniformReads()).toBe(0);
  });

  it('the key changes when a program is swapped for another with the same count', () => {
    expect(linkStatusOf(rig([true, true]).renderer)!.key).toBe('10,11');
    const swapped = rig([true, true]);
    swapped.renderer.info.programs[1]!.id = 99;
    expect(linkStatusOf(swapped.renderer)!.key).toBe('10,99');
  });

  it('is null when the context is lost or there is no program list', () => {
    expect(linkStatusOf(rig([true], true).renderer)).toBeNull();
    expect(
      linkStatusOf({ getContext: () => ({ isContextLost: () => false }) as never, info: {} }),
    ).toBeNull();
  });
});
