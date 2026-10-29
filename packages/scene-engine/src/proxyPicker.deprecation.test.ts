import type * as Registry from '../../scene-schema/src/taxonomy/registry';
import { expect, it, vi } from 'vitest';
vi.mock('../../scene-schema/src/taxonomy/registry', async (importOriginal) => {
  const original = await importOriginal<typeof Registry>();
  const sofa = original.CAPTURE_REGISTRY.find((def) => def.key === 'seating.sofa')!;
  return {
    CAPTURE_REGISTRY: [
      ...original.CAPTURE_REGISTRY,
      {
        ...sofa,
        key: 'seating.retired_sofa',
        deprecated: true,
        replacedBy: 'seating.sofa',
        aliases: ['retired_couch'],
      },
    ],
  };
});
vi.mock('@keyif/scene-schema', () => import('../../scene-schema/src/index'));
import { pickProxyTemplate, type ProxyTemplate } from './proxyPicker';
import { CapturedObjectSchema } from '@keyif/scene-schema';
it('uses a canonical template after resolving a deprecated captured key', () => {
  const object = CapturedObjectSchema.parse({
    id: 'a',
    category: 'seating.retired_sofa',
    rawCategory: 'retired',
    width: 2,
    depth: 1,
    height: 1,
    position: { x: 0, y: 0, z: 0 },
    rotationY: 0,
  });
  const template: ProxyTemplate = {
    id: 'a',
    code: 'sofa',
    captureKeys: ['seating.sofa'],
    categorySlug: null,
    anchorType: 'FLOOR',
    fixtureType: 'NONE',
    bounds: { w: 2, d: 1, h: 1 },
    ranges: {
      widthMinCm: 100,
      widthMaxCm: 300,
      depthMinCm: 50,
      depthMaxCm: 150,
      heightMinCm: 50,
      heightMaxCm: 150,
    },
    glbUrl: '/a.glb',
  };
  expect(pickProxyTemplate(object, [template])).toBe(template);
});
