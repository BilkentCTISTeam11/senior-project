import { describe, expect, it } from 'vitest';
import { CapturedObjectSchema } from '@keyif/scene-schema';
import { capturedYawToGlbFront, pickProxyTemplate, type ProxyTemplate } from './proxyPicker';
const object = CapturedObjectSchema.parse({
  id: 'scan',
  category: 'seating.sofa',
  width: 2,
  depth: 1,
  height: 1,
  position: { x: 0, y: 0, z: 0 },
  rotationY: 0,
});
const template = (patch: Partial<ProxyTemplate> = {}): ProxyTemplate => ({
  id: 't',
  code: 'base',
  categorySlug: 'kanepe',
  captureKeys: [],
  anchorType: 'FLOOR',
  fixtureType: 'NONE',
  bounds: { w: 2, d: 1, h: 1 },
  ranges: {
    widthMinCm: 160,
    widthMaxCm: 240,
    depthMinCm: 80,
    depthMaxCm: 120,
    heightMinCm: 80,
    heightMaxCm: 120,
  },
  glbUrl: '/model.glb',
  ...patch,
});
describe('proxy picker', () => {
  it('ranks exact, ancestor key, category, ancestor category in order', () => {
    const choices = [
      template({ code: 'category' }),
      template({ code: 'ancestor-category', categorySlug: 'oturma-grubu' }),
      template({ code: 'ancestor', categorySlug: null, captureKeys: ['seating'] }),
      template({ code: 'exact', categorySlug: null, captureKeys: ['seating.sofa'] }),
    ];
    expect(pickProxyTemplate(object, choices)?.code).toBe('exact');
    expect(pickProxyTemplate(object, choices.slice(0, 3))?.code).toBe('ancestor');
    expect(pickProxyTemplate(object, choices.slice(0, 2))?.code).toBe('category');
    expect(pickProxyTemplate(object, [choices[1]!])?.code).toBe('ancestor-category');
  });
  it('falls through an ineligible exact tier, never uses a different explicit subtype', () => {
    expect(
      pickProxyTemplate(object, [
        template({ code: 'exact', captureKeys: ['seating.sofa'], anchorType: 'WALL' }),
        template(),
      ])?.code,
    ).toBe('base');
    expect(
      pickProxyTemplate(object, [template({ captureKeys: ['seating.corner_sofa'] })]),
    ).toBeUndefined();
  });
  it('canonicalizes aliases, legacy RoomPlan keys and future subtype prefixes', () => {
    for (const category of ['sofa', 'seating.sofa.future'])
      expect(
        pickProxyTemplate({ ...object, category }, [
          template({ captureKeys: ['seating.sofa'], categorySlug: null }),
        ]),
      ).toBeDefined();
    expect(
      pickProxyTemplate({ ...object, category: 'pendant_light', anchor: 'CEILING' }, [
        template({
          anchorType: 'CEILING',
          bounds: { w: 2, d: 1, h: 1 },
          captureKeys: ['lighting.pendant'],
          categorySlug: null,
        }),
      ]),
    ).toBeDefined();
  });
  it('filters unknown and non-item roles while allowing fixtures', () => {
    for (const category of [
      'unknown',
      'garbage',
      'structure.column',
      'openings.door',
      'surfaces.floor',
    ])
      expect(
        pickProxyTemplate({ ...object, category }, [template({ captureKeys: [category] })]),
      ).toBeUndefined();
    expect(
      pickProxyTemplate({ ...object, category: 'bathroom.toilet' }, [
        template({ captureKeys: ['bathroom.toilet'] }),
      ]),
    ).toBeDefined();
  });
  it('matches WALL anchors and explicit anchor overrides', () => {
    const wall = template({ anchorType: 'WALL', captureKeys: ['electronics.television'] });
    expect(pickProxyTemplate({ ...object, category: 'television' }, [wall])).toBe(wall);
    expect(
      pickProxyTemplate({ ...object, category: 'television', anchor: 'FLOOR' }, [wall]),
    ).toBeUndefined();
  });
  it('converts metres to centimetres and accepts inclusive tolerance boundaries', () => {
    const t = template({
      ranges: {
        widthMinCm: 200,
        widthMaxCm: 200,
        // One ranged axis keeps this a ranged template (point-range templates follow the M9 N9 rule below).
        depthMinCm: 80,
        depthMaxCm: 100,
        heightMinCm: 100,
        heightMaxCm: 100,
      },
    });
    expect(pickProxyTemplate({ ...object, width: 1.5 }, [t])).toBe(t);
    expect(pickProxyTemplate({ ...object, width: 2.5 }, [t])).toBe(t);
    expect(pickProxyTemplate({ ...object, width: 1.499 }, [t])).toBeUndefined();
    expect(pickProxyTemplate({ ...object, height: 1.251 }, [t])).toBeUndefined();
  });
  it('caps distortion on every axis, including corrupt bounds', () => {
    for (const bounds of [
      { w: 1, d: 1, h: 1 },
      { w: 2, d: 2, h: 1 },
      { w: 2, d: 1, h: 0 },
      { w: NaN, d: 1, h: 1 },
    ])
      expect(pickProxyTemplate(object, [template({ bounds })])).toBeUndefined();
  });
  it('ranks distortion then code deterministically without mutating candidates', () => {
    const choices = [
      template({ code: 'z' }),
      template({ code: 'b', bounds: { w: 2.2, d: 1, h: 1 } }),
      template({ code: 'a' }),
    ];
    expect(pickProxyTemplate(object, choices)?.code).toBe('a');
    expect(choices.map((t) => t.code)).toEqual(['z', 'b', 'a']);
  });
  it('ignores distortion on thin mirror depth and rug height while keeping range tolerance', () => {
    for (const [category, axis, bound] of [
      ['decor.mirror', 'depth', 'd'],
      ['textiles.rug', 'height', 'h'],
    ] as const) {
      const scan = { ...object, category, [axis]: 0.03, anchor: 'FLOOR' as const };
      const base = template({
        captureKeys: [category],
        bounds: { w: 2, d: 1, h: 1, [bound]: 0.01 },
        ranges: { ...template().ranges, [`${axis}MinCm`]: 1, [`${axis}MaxCm`]: 4 },
      });
      // The 3x thin-axis ratio must affect neither the cap nor ranking.
      const closerThinAxis = { ...base, code: 'z', bounds: { ...base.bounds, [bound]: 0.03 } };
      expect(pickProxyTemplate(scan, [closerThinAxis, { ...base, code: 'a' }])?.code).toBe('a');
      expect(pickProxyTemplate({ ...scan, [axis]: 0.051 }, [base])).toBeUndefined();
      expect(
        pickProxyTemplate(scan, [{ ...base, bounds: { ...base.bounds, [bound]: 0.05 } }]),
      ).toBeDefined();
      expect(
        pickProxyTemplate({ ...scan, [axis]: 0.01 }, [
          { ...base, bounds: { ...base.bounds, [bound]: 0.05 } },
        ]),
      ).toBeUndefined();
    }
  });
  it('shares captured facing without an offset', () =>
    expect(capturedYawToGlbFront(1.2)).toBe(1.2));
});

describe('point-range templates (M9 N9)', () => {
  const point = (patch: Partial<ProxyTemplate> = {}) =>
    template({
      code: 'point',
      bounds: { w: 1, d: 1, h: 1 },
      ranges: { widthMinCm: 100, widthMaxCm: 100, depthMinCm: 100, depthMaxCm: 100, heightMinCm: 100, heightMaxCm: 100 },
      ...patch,
    });
  const scan = (w: number, d: number, h: number, patch: Record<string, unknown> = {}) => ({ ...object, width: w, depth: d, height: h, ...patch });
  it('skips the ±25 % range gate and accepts 0.5–2.0 inclusive on one axis', () => {
    const t = point();
    expect(pickProxyTemplate(scan(2, 1, 1), [t])).toBe(t);
    expect(pickProxyTemplate(scan(0.5, 1, 1), [t])).toBe(t);
    expect(pickProxyTemplate(scan(2.01, 1, 1), [t])).toBeUndefined();
    expect(pickProxyTemplate(scan(0.49, 1, 1), [t])).toBeUndefined();
  });
  it('caps the total distortion at Σ|ln r| ≤ 1.2', () => {
    const t = point();
    expect(pickProxyTemplate(scan(1.8, 1.8, 1), [t])).toBe(t); // 1.18
    expect(pickProxyTemplate(scan(1.9, 1.9, 1), [t])).toBeUndefined(); // 1.28
    expect(pickProxyTemplate(scan(1.5, 1.5, 1.5), [t])).toBeUndefined(); // 1.22
  });
  it('accepts Σ|ln r| exactly at 1.2', () => {
    const t = point();
    expect(pickProxyTemplate(scan(Math.exp(0.6), Math.exp(0.6), 1), [t])).toBe(t);
  });
  it('keeps the range gate and the ratio when only the scan axis is thin', () => {
    const t = point({ bounds: { w: 1, d: 0.1, h: 1 }, ranges: { widthMinCm: 100, widthMaxCm: 100, depthMinCm: 10, depthMaxCm: 10, heightMinCm: 100, heightMaxCm: 100 } });
    expect(pickProxyTemplate(scan(1, 0.04, 1), [t])).toBeUndefined(); // 4 cm < 10 × 0.75
    expect(pickProxyTemplate(scan(1, 0.08, 1), [t])).toBe(t);
  });
  it('treats ranges within 0.5 cm as one size', () => {
    const t = point({ ranges: { widthMinCm: 100, widthMaxCm: 100.4, depthMinCm: 100, depthMaxCm: 100, heightMinCm: 100, heightMaxCm: 100 } });
    expect(pickProxyTemplate(scan(1.9, 1, 1), [t])).toBe(t);
  });
  it('leaves ranged and mixed templates on the M8-13 rules', () => {
    const mixed = point({ ranges: { widthMinCm: 100, widthMaxCm: 100, depthMinCm: 80, depthMaxCm: 120, heightMinCm: 100, heightMaxCm: 100 } });
    expect(pickProxyTemplate(scan(1.6, 1, 1), [mixed])).toBeUndefined(); // range gate: 160 > 125
    expect(pickProxyTemplate(scan(1.25, 1, 1), [mixed])).toBe(mixed);
    // A ranged template at the old per-axis limit on three axes (Σ ≈ 1.53) stays accepted.
    const ranged = template({ bounds: { w: 1, d: 1, h: 1 }, ranges: { widthMinCm: 100, widthMaxCm: 200, depthMinCm: 100, depthMaxCm: 200, heightMinCm: 100, heightMaxCm: 200 } });
    expect(pickProxyTemplate(scan(1.66, 1.66, 1.66), [ranged])).toBe(ranged);
    expect(pickProxyTemplate(scan(1.7, 1, 1), [ranged])).toBeUndefined();
  });
  it('keeps the range gate on thin axes', () => {
    const rug = point({ captureKeys: ['textiles.rug'], bounds: { w: 2, d: 3, h: 0.01 }, ranges: { widthMinCm: 200, widthMaxCm: 200, depthMinCm: 300, depthMaxCm: 300, heightMinCm: 1, heightMaxCm: 1 } });
    const flat = { category: 'textiles.rug', anchor: 'FLOOR' as const };
    expect(pickProxyTemplate(scan(2, 3, 0.01, flat), [rug])).toBe(rug);
    expect(pickProxyTemplate(scan(2, 3, 0.04, flat), [rug])).toBeUndefined(); // 4 cm > 1 cm × 1.25
    const mirror = point({ captureKeys: ['decor.mirror'], anchorType: 'WALL', bounds: { w: 0.72, d: 0.05, h: 1.7 }, ranges: { widthMinCm: 72, widthMaxCm: 72, depthMinCm: 5, depthMaxCm: 5, heightMinCm: 170, heightMaxCm: 170 } });
    expect(pickProxyTemplate(scan(0.72, 0.03, 1.7, { category: 'decor.mirror', anchor: 'WALL' }), [mirror])).toBeUndefined(); // 3 cm < 5 × 0.75
    expect(pickProxyTemplate(scan(0.72, 0.04, 1.7, { category: 'decor.mirror', anchor: 'WALL' }), [mirror])).toBe(mirror);
  });
  it('keeps the anchor gate and stretches a WALL template up to 2× width', () => {
    const tv = point({ captureKeys: ['electronics.television'], anchorType: 'WALL', bounds: { w: 1, d: 0.1, h: 0.6 }, ranges: { widthMinCm: 100, widthMaxCm: 100, depthMinCm: 10, depthMaxCm: 10, heightMinCm: 60, heightMaxCm: 60 } });
    const wall = { category: 'electronics.television', anchor: 'WALL' as const };
    expect(pickProxyTemplate(scan(2, 0.1, 0.6, wall), [tv])).toBe(tv);
    expect(pickProxyTemplate(scan(2, 0.1, 0.6, { ...wall, anchor: 'FLOOR' }), [tv])).toBeUndefined();
  });
  it('rejects non-finite or non-positive scans and bounds', () => {
    const t = point();
    for (const s of [scan(NaN, 1, 1), scan(Infinity, 1, 1), scan(0, 1, 1), scan(-1, 1, 1)])
      expect(pickProxyTemplate(s, [t])).toBeUndefined();
    expect(pickProxyTemplate(scan(1, 1, 1), [point({ bounds: { w: NaN, d: 1, h: 1 } })])).toBeUndefined();
  });
});
