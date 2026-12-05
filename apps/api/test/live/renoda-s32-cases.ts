import { CASES, type PlanItem } from './renoda-plan-cases';

// Frozen before S3.2 spend. C04 expects reciprocal original poses, not numeric displacements.
// C14 requires one typed paint residual; conversational acknowledgement alone does not cover it.
const fresh = [
  { key: 'N01:en', base: 'C04', lang: 'en', brief: 'Put the armchair where the coffee table is now, and put the coffee table in the armchair’s old spot.' },
  { key: 'N02:tr', base: 'C05', lang: 'tr', brief: 'TV ünitesini yarım metre güneye kaydır. Sehpayı 30 cm kuzeye çek.' },
] as const;

export const s32Cases: PlanItem[] = [
  ...(['C04:tr', 'C14:tr', 'C14:en', 'C05:tr', 'C05:en'] as const).map(key => {
    const [id, lang] = key.split(':') as [string, 'tr' | 'en'];
    return { key, case: CASES.find(c => c.id === id)!, lang };
  }),
  ...fresh.map(c => ({ key: c.key, case: { ...CASES.find(x => x.id === c.base)!, brief: { [c.lang]: c.brief } }, lang: c.lang })),
];

// Supplemental held-out combination, registered before its first provider request.
const combo = CASES.find(c => c.id === 'C05')!;
s32Cases.push({
  key: 'N03:en', lang: 'en',
  case: {
    ...combo, id: 'N03', topic: 'new lamp and chair combination', langs: ['en'], source: 'new combination in F1',
    brief: { en: 'Shift the floor lamp 25 cm west and the armchair 40 cm east. Leave the sofa exactly where it is.' },
    expect: { primary: 'full', appropriate: [], keep: ['sofa-1'], moved: ['lamp-1', 'chair-1'], edgeSets: [[]],
      actions: [
        { target: 'lamp-1', modes: ['move'], clauses: [{ kind: 'displacement', frame: 'world', direction: 'west', distanceM: 0.25 }] },
        { target: 'chair-1', modes: ['move'], clauses: [{ kind: 'displacement', frame: 'world', direction: 'east', distanceM: 0.4 }] },
      ], geo: [{ k: 'delta', id: 'lamp-1', dx: -0.25, dz: 0 }, { k: 'delta', id: 'chair-1', dx: 0.4, dz: 0 }, { k: 'exact', id: 'sofa-1' }] },
    ideal: {},
  },
});
