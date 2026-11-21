import { createHash } from 'node:crypto';
import { balconies, buildRoofs, envelopeMeshes } from '@keyif/scene-engine';
import { describe, expect, it } from 'vitest';
import evimFixture from '../../../../packages/scene-engine/src/__fixtures__/evimStairHome.json';
import { tryBuildEnvelope } from './exteriorEnvelope';
import { buildSkin } from './homeEnvelopeMeshes';
import type { HomeDetail } from './homes.api';

/**
 * P3-8e S5 (spec Rev 2 item 10): the home skin must not change when the shared merge step is factored out for the building skin. A digest per level
 * and material group of what `buildSkin` makes for the Evim fixture (vertex and index counts, a hash of the positions rounded to 1e-4 and of the indices).
 * Recorded on the code BEFORE the extraction; the same file is green after it.
 */
const EVIM = { ...(evimFixture as unknown as HomeDetail), id: 'h-evim', name: 'Evim', customName: null, createdAt: '', updatedAt: '2026-11-15T00:00:00Z' } as HomeDetail;

function digest(detail: 'LOW' | 'HIGH') {
  const env = tryBuildEnvelope(EVIM, null)!;
  const bal = balconies(EVIM, env, { floorAboveGround: 0 });
  const roofs = buildRoofs(env, null);
  const skin = buildSkin(envelopeMeshes(env, bal, roofs, null, detail));
  const rows: string[] = [];
  for (const [levelId, parts] of skin.levels) {
    for (const { group, geo } of parts) {
      const pos = geo.getAttribute('position').array as Float32Array;
      const idx = geo.getIndex()!.array as ArrayLike<number>;
      const h = createHash('sha1');
      h.update(Array.from(pos, (n) => Math.round(n * 1e4)).join(','));
      h.update('|');
      h.update(Array.from(idx).join(','));
      rows.push(`${levelId} ${group} v${pos.length / 3} i${idx.length} ${h.digest('hex').slice(0, 12)}`);
    }
  }
  return { detail: skin.detail, triangles: skin.triangles, rows };
}

describe('the home skin of the Evim fixture (golden for the S5 extraction)', () => {
  it('LOW detail', () => expect(digest('LOW')).toMatchSnapshot());
  it('HIGH detail', () => expect(digest('HIGH')).toMatchSnapshot());
});
