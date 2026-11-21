import type { ProxyTemplate } from '@keyif/scene-engine';
import { RoomDocumentSchema } from '@keyif/scene-schema';
import { describe, expect, it } from 'vitest';
import type { CatalogueData, CatalogueReader } from './catalogue.js';
import { Gallery, type Product } from './core/score.js';
import { MATCH_LIMITS, runMatch } from './engine.js';
import type { MatchProposal } from './proposal.js';

// M9 N9: a point-range seed template now covers a scanned sofa 24 % wider than its one size. The only proposal change is
// KEEP -> GENERIC for objects without a product; product tiers (CHOOSE/AUTO) are untouched. Synthetic fixtures only.
const noYield = async () => undefined;
const box = (id: string, category: string, w: number, h: number, d: number, x: number) => ({
  id, category, width: w, height: h, depth: d, position: { x, y: h / 2, z: 2 }, rotationY: 0, source: 'ROOMPLAN',
});
const room = RoomDocumentSchema.parse({
  schemaVersion: 1, source: 'CAPTURE', originClass: 'A', floorPolygon: [[0, 0], [8, 0], [8, 5], [0, 5]], ceilingHeight: 2.6,
  capturedObjects: [box('sofa', 'seating.sofa', 2.36, 0.72, 1.1, 2), box('chair', 'seating.chair', 0.48, 0.84, 0.52, 6)],
});
const sofaTemplate: ProxyTemplate = {
  id: 'kenney-sofa', code: 'kenney-sofa', categorySlug: 'kanepe', captureKeys: ['seating.sofa'], anchorType: 'FLOOR', fixtureType: 'NONE',
  bounds: { w: 1.9, d: 0.86, h: 0.9 },
  ranges: { widthMinCm: 190, widthMaxCm: 190, depthMinCm: 86, depthMaxCm: 86, heightMinCm: 90, heightMaxCm: 90 },
  glbUrl: '/sofa.glb',
};
const chairProduct: Product = { productId: 'p-chair', slug: 'sandalye', familyId: null, dims: [0.48, 0.84, 0.52], anchor: 'FLOOR', boundsOk: true };
const catalogue = (proxyTemplates: ProxyTemplate[]): CatalogueReader => {
  const data: CatalogueData = { products: [chairProduct], childrenOf: new Map(), colours: new Map(), proxyTemplates, boundsMismatch: 0, version: 'v1' };
  return { async load() { return data; }, async gallery() { return Gallery.fromRows([]); } };
};
async function proposal(templates: ProxyTemplate[]) {
  const res = await runMatch(
    { run: { id: 'r', roomId: '11111111-1111-4111-8111-111111111111', userId: '22222222-2222-4222-8222-222222222222', pass: 'SIZE', docHash: 'dh', cropHash: 'none', matcherVersion: 'v' }, room, crops: [], limits: MATCH_LIMITS },
    { crops: undefined, catalogue: catalogue(templates), yieldFn: noYield },
  );
  if (res.kind !== 'proposal') throw new Error('expected a proposal');
  return res.proposal as MatchProposal;
}
const tierOf = (p: MatchProposal, id: string) => p.entries.find((e) => e.capturedId === id)?.tier;

describe('N9 point-range templates in the matcher', () => {
  it('turns the product-less sofa from KEEP into GENERIC and leaves the chair tier alone', async () => {
    const without = await proposal([]);
    const withTemplate = await proposal([sofaTemplate]);
    expect(tierOf(without, 'sofa')).toBe('KEEP');
    expect(tierOf(withTemplate, 'sofa')).toBe('GENERIC');
    expect(withTemplate.entries.find((e) => e.capturedId === 'sofa')?.generic).toEqual({ templateId: 'kenney-sofa' });
    expect(tierOf(withTemplate, 'chair')).toBe(tierOf(without, 'chair'));
    expect(['CHOOSE', 'AUTO']).toContain(tierOf(withTemplate, 'chair'));
  });
});
