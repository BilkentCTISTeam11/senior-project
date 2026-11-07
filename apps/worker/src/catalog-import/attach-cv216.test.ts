import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  FAMILY_ATTACH_PINS,
  planFamilyAttach,
  type FamilyAttachPins,
} from '@keyif/catalog-manifest/family-attach';
import {
  boundSibling,
  synthAttach,
  synthProductKey,
  withBound,
  withFamilySnapshot,
  type SynthFamilySpec,
} from '../../../../packages/catalog-manifest/src/testing/attach-synthetic';
import {
  assertAttachFixtureOverrides,
  fixtureOverrideTargets,
  isCommittedAttachInputSet,
} from './attach-cv216.js';
import type { AttachPlanBase } from './attach.js';
import { run } from './cli.js';
import { sha256 } from '@keyif/catalog-manifest';

/** The committed reference plan of the attach planner (packages/catalog-manifest fixtures, built exactly as its golden test does). */
function goldenInput() {
  const specs: SynthFamilySpec[] = [
    {
      members: 4,
      wave: 'seeded',
      category: 'both',
      siblingMounts: ['wall', 'wall', 'floor'],
      chips: [0, 1],
    },
    { members: 3, wave: 'seeded', axis: 'COLOUR_SIZE' },
    { members: 4, wave: 'new', chips: [1], held: [1] },
    { members: 3, wave: 'new' },
    { members: 3, wave: 'new', siblingMounts: ['wall', 'floor'] },
    { members: 3, wave: 'new' },
  ];
  const s = synthAttach(specs);
  return withFamilySnapshot(
    withBound(
      withFamilySnapshot(s.input, synthProductKey(2), (r) => ({
        ...r,
        anchor: { ...r.anchor!, status: 'INACTIVE' },
      })),
      boundSibling(s.families[1]!, 0),
      boundSibling(s.families[5]!, 0, { recordSha256: sha256('changed record') }),
    ),
    synthProductKey(4),
    (r) => ({ ...r, sourceProductId: null }),
  );
}
const pinsOf = (base: Pick<AttachPlanBase, 'inputs'>): FamilyAttachPins => ({
  ...FAMILY_ATTACH_PINS,
  manifestsSha256: base.inputs.manifestsSha256,
  registrySha256: base.inputs.registrySha256,
  reportSha256: base.inputs.reportSha256,
  selectionR4BulkSha256: base.inputs.selectionR4BulkSha256,
  selectionR4FamiliesSha256: base.inputs.selectionR4FamiliesSha256,
  variantLabelsSha256: base.inputs.variantLabelsSha256,
});
/** The same input with every member of family 1 in `panel-armatur` (an override leaf; the planner still writes the pinned NONE). */
function intoPanelArmatur(base: AttachPlanBase): AttachPlanBase {
  const family = base.families.find((f) => f.members.length > 1)!;
  const members = new Set(family.members);
  return {
    ...base,
    members: base.members.map((m) =>
      members.has(m.modelKey) ? { ...m, categorySlug: 'panel-armatur' } : m,
    ),
  };
}

describe('CV2-16a attach pre-check (fixture_type_override_ignored)', () => {
  it('the committed reference inputs plan to the same sha as before; the pre-check passes and changes nothing', () => {
    const input = goldenInput();
    const golden = JSON.parse(
      readFileSync(
        new URL(
          '../../../../packages/catalog-manifest/src/fixtures/family-attach-golden-v1/plan.json',
          import.meta.url,
        ),
        'utf8',
      ),
    ) as { planSha256: string };
    const { snapshot: _snapshot, ...base } = input;
    expect(() => assertAttachFixtureOverrides(base, pinsOf(base))).not.toThrow();
    expect(planFamilyAttach(input).planSha256).toBe(golden.planSha256);
  });

  it('refuses a new run (inputs other than the committed set) that targets panel-armatur, before any connection', () => {
    const { snapshot: _snapshot, ...base } = goldenInput();
    const panel = intoPanelArmatur(base);
    expect(fixtureOverrideTargets(panel)).toEqual(['panel-armatur']);
    expect(isCommittedAttachInputSet(panel, FAMILY_ATTACH_PINS)).toBe(false);
    expect(() => assertAttachFixtureOverrides(panel, FAMILY_ATTACH_PINS)).toThrow(
      'fixture_type_override_ignored',
    );
    // The committed set itself is never refused (its plan sha must not move).
    expect(() => assertAttachFixtureOverrides(panel, pinsOf(panel))).not.toThrow();
    // A new run elsewhere is fine.
    expect(fixtureOverrideTargets(base)).toEqual([]);
    expect(() => assertAttachFixtureOverrides(base, FAMILY_ATTACH_PINS)).not.toThrow();
  });

  it('the committed-set check compares every set pin and skips the still-unset ones', () => {
    const { snapshot: _snapshot, ...base } = goldenInput();
    const pins = pinsOf(base);
    expect(isCommittedAttachInputSet(base, pins)).toBe(true);
    expect(isCommittedAttachInputSet(base, { ...pins, variantLabelsSha256: null })).toBe(true);
    expect(isCommittedAttachInputSet(base, { ...pins, reportSha256: sha256('other') })).toBe(false);
  });

  it('the CLI refuses plan and apply of such a set before opening a connection (the environment has no reachable database)', async () => {
    const { snapshot: _snapshot, ...base } = goldenInput();
    const attachSet = {
      base: intoPanelArmatur(base),
      staged: {},
      bytesOf: async () => Buffer.alloc(0),
    };
    const env = {
      DATABASE_URL: 'postgres://t:t@localhost:1/keyif_catalog_e2e',
      S3_BUCKET: 'keyif-catalog',
      ASSET_PUBLIC_URL: 'http://localhost:9000/keyif-catalog',
    };
    for (const mode of ['plan', 'apply'])
      await expect(
        run([mode, '--kind', 'attach', '--profile', 'e2e'], env, { attachSet }),
      ).rejects.toThrow('fixture_type_override_ignored');
  });
});
