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
        depthMinCm: 100,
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
