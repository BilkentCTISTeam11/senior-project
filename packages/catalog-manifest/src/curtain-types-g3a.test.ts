import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CURTAIN_TYPES_G3A, curtainTypeOfModelKey } from './curtain-types-g3a';
import { G3A_ASSET_IDS, G3A_LOOK_FACTS } from './index';

const bytes = readFileSync(new URL('../data/selection-r2-sources/opening-sources-g3a.json', import.meta.url));
const rows = JSON.parse(bytes.toString()) as { name: string; params: { look: string } }[];

/** The delta's identity function (`planIdentity`): `${source}:model:${modelId}`; the G3a source is `renoda-fixture`. */
const regenerated = Object.fromEntries(
  rows.map((r) => [`renoda-fixture:model:${r.name}`, G3A_LOOK_FACTS[r.params.look]!.layer === 'tul' ? 'SHEER' : 'DRAPE']),
);

describe('CV2-21 curtain types of the 33 G3a curtains (shared constant, N3)', () => {
  it('is generated from the frozen sources (sha 7ea442da...) and equals the regenerated map', () => {
    expect(createHash('sha256').update(bytes).digest('hex')).toBe('7ea442daacdff5655bcc56052993e06353790c109c1c8d24a9bee75523080dbd');
    expect(CURTAIN_TYPES_G3A).toEqual(regenerated);
  });
  it('covers exactly the 33 G3a asset ids: 15 SHEER, 18 DRAPE, no BLACKOUT', () => {
    expect(Object.keys(CURTAIN_TYPES_G3A).sort()).toEqual(G3A_ASSET_IDS.map((id) => `renoda-fixture:model:${id}`).sort());
    const count = (t: string) => Object.values(CURTAIN_TYPES_G3A).filter((x) => x === t).length;
    expect([count('SHEER'), count('DRAPE'), count('BLACKOUT')]).toEqual([15, 18, 0]);
  });
  it('maps by look: tul looks are SHEER, fon looks are DRAPE', () => {
    expect(curtainTypeOfModelKey('renoda-fixture:model:perde-santuk-tul-ekru-200')).toBe('SHEER');
    expect(curtainTypeOfModelKey('renoda-fixture:model:perde-kruse-tul-beyaz-140')).toBe('SHEER');
    expect(curtainTypeOfModelKey('renoda-fixture:model:perde-keten-fon-bej-280')).toBe('DRAPE');
    expect(curtainTypeOfModelKey('renoda-fixture:model:perde-kadife-fon-gri-200')).toBe('DRAPE');
  });
  it('knows no other key (a prototype name is not a key)', () => {
    expect(curtainTypeOfModelKey('abo:model:x')).toBeUndefined();
    expect(curtainTypeOfModelKey('constructor')).toBeUndefined();
  });
  it('is frozen', () => {
    expect(Object.isFrozen(CURTAIN_TYPES_G3A)).toBe(true);
  });
});
