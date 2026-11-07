import { describe, expect, it } from 'vitest';
import {
  autoUpgradeArmed,
  boundsFitDistance,
  createFitMeasure,
  hdReducer,
  INITIAL_HD_STATE,
  wantsHd,
  type HdState,
  restartFitMeasure,
  shouldUpgrade,
  stepFitMeasure,
  upgradeThreshold,
  UPGRADE_K,
  viewerTierUrls,
} from './modelTier';

describe('viewerTierUrls', () => {
  const asset = { glbUrl: '/p.glb', mobileGlbUrl: '/m.glb' };
  it('opens on the derivative and upgrades to the primary in a browser', () => {
    expect(viewerTierUrls(asset, { embedded: false })).toEqual({
      initial: '/m.glb',
      upgrade: '/p.glb',
    });
  });
  it('embedded / app host: derivative only, never an upgrade (unchanged from previewAssetUrl)', () => {
    expect(viewerTierUrls(asset, { embedded: true })).toEqual({ initial: '/m.glb', upgrade: null });
    expect(viewerTierUrls({ glbUrl: '/p.glb' }, { embedded: true })).toEqual({
      initial: '/p.glb',
      upgrade: null,
    });
  });
  it('no derivative: the primary first and nothing to upgrade to', () => {
    expect(viewerTierUrls({ glbUrl: '/p.glb', mobileGlbUrl: null }, { embedded: false })).toEqual({
      initial: '/p.glb',
      upgrade: null,
    });
  });
  it('equal URLs: no upgrade', () => {
    expect(
      viewerTierUrls({ glbUrl: '/p.glb', mobileGlbUrl: '/p.glb' }, { embedded: false }),
    ).toEqual({
      initial: '/p.glb',
      upgrade: null,
    });
  });
  it('null asset or no primary', () => {
    expect(viewerTierUrls(null, { embedded: false })).toEqual({ initial: null, upgrade: null });
    expect(viewerTierUrls({ glbUrl: null, mobileGlbUrl: '/m.glb' }, { embedded: false })).toEqual({
      initial: '/m.glb',
      upgrade: null,
    });
  });
});

describe('upgradeThreshold', () => {
  // The viewer: fov 45, Bounds margin 1.3, minDistance = 0.7 × largest dimension (the model is normalised to it).
  const FOV = 45;
  const MARGIN = 1.3;
  const fixtures: { name: string; size: [number, number, number]; aspect: number }[] = [
    { name: 'wide sofa 2.0×0.9×0.8', size: [2, 0.8, 0.9], aspect: 16 / 9 },
    { name: '2 m LED strip 2.0×0.02×0.02', size: [2, 0.02, 0.02], aspect: 16 / 9 },
    { name: '0.5 m cube', size: [0.5, 0.5, 0.5], aspect: 16 / 9 },
    { name: 'sofa on a portrait canvas', size: [2, 0.8, 0.9], aspect: 9 / 19.5 },
  ];

  it('portrait canvases fit from further away', () => {
    const [sofa, , , portrait] = fixtures;
    expect(boundsFitDistance(portrait!.size, FOV, portrait!.aspect, MARGIN)).toBeGreaterThan(
      boundsFitDistance(sofa!.size, FOV, sofa!.aspect, MARGIN),
    );
  });

  // /embed: margin 1.3, minDistance 0.7 × extent. Product page modal: margin 1.6, minDistance max(0.25 × extent, 0.1 m).
  const viewers = [
    { viewer: 'embed', margin: MARGIN, minDistance: (extent: number) => extent * 0.7 },
    { viewer: 'modal', margin: 1.6, minDistance: (extent: number) => Math.max(extent * 0.25, 0.1) },
  ];
  const cases = viewers.flatMap((v) => fixtures.map((f) => ({ ...f, ...v })));

  it.each(cases)(
    '$viewer, $name: reachable, strict at the boundary',
    ({ size, aspect, margin, minDistance: minFor }) => {
      const extent = Math.max(...size);
      const minDistance = minFor(extent);
      const fitted = boundsFitDistance(size, FOV, aspect, margin);
      const threshold = upgradeThreshold(fitted, minDistance);
      expect(threshold).toBe(Math.max(UPGRADE_K * fitted, 1.2 * minDistance));
      // Reachable: the controls can get strictly closer than the threshold.
      expect(threshold).toBeGreaterThanOrEqual(minDistance);
      expect(threshold).toBeLessThan(fitted);
      expect(shouldUpgrade(threshold, threshold)).toBe(false);
      expect(shouldUpgrade(threshold - 1e-6, threshold)).toBe(true);
      expect(shouldUpgrade(fitted, threshold)).toBe(false);
    },
  );

  it('the 1.2 × minDistance floor wins when the fit is tight', () => {
    expect(upgradeThreshold(1, 1)).toBe(1.2);
    expect(upgradeThreshold(10, 1)).toBe(6);
  });
});

describe('fit measurement', () => {
  it('latches the first steady distance ≥ 0.35 s after the fit, and re-measures on restart', () => {
    const m = createFitMeasure();
    stepFitMeasure(m, 0, 5);
    expect(m.fitted).toBeNull(); // no fit yet
    restartFitMeasure(m, 1);
    stepFitMeasure(m, 1.1, 4); // animating
    stepFitMeasure(m, 1.2, 3.2);
    stepFitMeasure(m, 1.3, 3.0);
    stepFitMeasure(m, 1.34, 3.0); // steady but too early
    expect(m.fitted).toBeNull();
    stepFitMeasure(m, 1.36, 2.9); // late enough but still moving (>0.1 %)
    expect(m.fitted).toBeNull();
    stepFitMeasure(m, 1.38, 2.9);
    expect(m.fitted).toBe(2.9);
    stepFitMeasure(m, 1.5, 1.0); // later zoom does not change the fitted distance
    expect(m.fitted).toBe(2.9);
    restartFitMeasure(m, 2); // resize refit
    expect(m.fitted).toBeNull();
    stepFitMeasure(m, 2.4, 4);
    stepFitMeasure(m, 2.41, 4);
    expect(m.fitted).toBe(4);
  });
});

describe('HD preference (CV2-15c)', () => {
  const run = (...events: ('closeUp' | 'toggle')[]): HdState =>
    events.reduce(hdReducer, INITIAL_HD_STATE);

  it('starts in auto without HD and armed for the close-up', () => {
    expect(INITIAL_HD_STATE).toEqual({ mode: 'auto', closeUp: false });
    expect(wantsHd(INITIAL_HD_STATE)).toBe(false);
    expect(autoUpgradeArmed(INITIAL_HD_STATE)).toBe(true);
  });

  it('a close-up in auto wants HD', () => {
    expect(wantsHd(run('closeUp'))).toBe(true);
    expect(run('closeUp').mode).toBe('auto');
  });

  it('toggle from auto without a close-up turns HD on by the user', () => {
    const s = run('toggle');
    expect(s.mode).toBe('user-on');
    expect(wantsHd(s)).toBe(true);
    expect(autoUpgradeArmed(s)).toBe(false);
  });

  it('toggle after an automatic upgrade turns it off by the user', () => {
    const s = run('closeUp', 'toggle');
    expect(s.mode).toBe('user-off');
    expect(wantsHd(s)).toBe(false);
    expect(autoUpgradeArmed(s)).toBe(false);
  });

  it('an explicit off wins: later close-ups never re-enable HD, only the toggle does', () => {
    const off = run('closeUp', 'toggle', 'closeUp', 'closeUp');
    expect(off.mode).toBe('user-off');
    expect(wantsHd(off)).toBe(false);
    expect(hdReducer(off, 'closeUp')).toBe(off);
    const on = hdReducer(off, 'toggle');
    expect(on.mode).toBe('user-on');
    expect(wantsHd(on)).toBe(true);
    expect(wantsHd(hdReducer(on, 'toggle'))).toBe(false);
  });

  it('a close-up while the user has HD on changes nothing', () => {
    const on = run('toggle');
    expect(hdReducer(on, 'closeUp')).toBe(on);
    expect(hdReducer(run('closeUp'), 'closeUp')).toEqual(run('closeUp'));
  });
});
