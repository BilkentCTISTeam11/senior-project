// S4.4 round 3 ADDITIVE mappings (frozen before any visual-v2 result is produced). The round-2 pins (mappings.ts) are untouched.
// (c) author-marked focals -> FocalDeclaration; author-marked symmetry pairs -> SymmetryDeclaration.
// Rules: kind is copied (the vocabularies coincide); id, itemId and point are copied; `source` is 'scene' for every fixture declaration
// (the scene author marked them; no declaration is user-authored in this benchmark). A symmetry pair's `axis.itemId` becomes `aboutItemId`;
// x/z axis forms (absent from the corpus) have no counterpart and are dropped by construction. Nothing is inferred from furniture slugs.
import type { ScenarioFacts } from '../benchmark-v2/fixtures';
import type { FocalDeclaration, SymmetryDeclaration } from '../v2';

export function mapFocalDeclarations(facts: Pick<ScenarioFacts, 'focals'>): FocalDeclaration[] {
  return facts.focals.map((f): FocalDeclaration => ({ id: f.id, kind: f.kind, source: 'scene',
    ...(f.itemId !== undefined ? { itemId: f.itemId } : {}), ...(f.point !== undefined ? { point: [f.point[0], f.point[1]] as [number, number] } : {}) }));
}
export function mapSymmetryDeclarations(facts: Pick<ScenarioFacts, 'symmetryPairs'>): SymmetryDeclaration[] {
  return facts.symmetryPairs.map((s): SymmetryDeclaration => ({ pair: [s.pair[0], s.pair[1]], source: 'scene', ...('itemId' in s.axis ? { aboutItemId: s.axis.itemId } : {}) }));
}
