/** CV2-05v-6b review fix-ups (docs/tasks/catalog/CV2-05v-6b-review.md): mount phrase both ways, existing-product union, counts, helper errors, resume canary. */
import { describe, expect, it } from 'vitest';
import { sha256 } from './identity';
import {
  attachPlanExitCode,
  attachProductId,
  planFamilyAttach,
  type AttachPlanInput,
  type FamilyAttachPlan,
} from './family-attach';
import {
  boundSibling,
  SYN_DEFAULTS,
  synthAttach,
  synthModelKey,
  synthProductKey,
  withBound,
  withFamilySnapshot,
} from './testing/attach-synthetic';

const sib = (n: number, i: number) => synthModelKey(n, i);
const memberOf = (plan: FamilyAttachPlan, modelKey: string) =>
  plan.families.flatMap((f) => f.members).find((m) => m.modelKey === modelKey)!;
const familyOf = (plan: FamilyAttachPlan, n: number) =>
  plan.families.find((f) => f.productKey === synthProductKey(n))!;
const first = (input: AttachPlanInput) => memberOf(planFamilyAttach(input), sib(1, 1));
const relabel = (input: AttachPlanInput, modelKey: string, label: string): AttachPlanInput => ({
  ...input,
  labels: {
    ...input.labels,
    families: input.labels.families.map((f) => ({
      ...f,
      members: f.members.map((m) => (m.modelKey === modelKey ? { ...m, label } : m)),
    })),
  },
});

describe('the mount phrase of a label is checked both ways', () => {
  const mixed = synthAttach([{ members: 3, category: 'both', siblingMounts: ['wall', 'floor'] }]);

  it('accepts the exact phrase of a mount-differing member and none on the others', () => {
    const plan = planFamilyAttach(mixed.input);
    expect(plan.families[0]!.members.map((m) => [m.label, m.class])).toEqual([
      ['Beyaz · Duvara monte', 'CREATE'],
      ['Gri', 'CREATE'],
    ]);
  });

  it('BLOCKs a missing phrase, a wrong phrase, two phrases and an extra phrase', () => {
    expect(first(relabel(mixed.input, sib(1, 1), 'Beyaz'))).toMatchObject({
      class: 'BLOCK',
      code: 'label_mount_missing',
    });
    expect(first(relabel(mixed.input, sib(1, 1), 'Beyaz · Tavana monte'))).toMatchObject({
      class: 'BLOCK',
      code: 'label_mount_wrong',
    });
    expect(first(relabel(mixed.input, sib(1, 1), 'Duvara monte · Zemin'))).toMatchObject({
      class: 'BLOCK',
      code: 'label_mount_wrong',
    });
    const extra = planFamilyAttach(relabel(mixed.input, sib(1, 2), 'Gri · Duvara monte'));
    expect(memberOf(extra, sib(1, 2))).toMatchObject({ class: 'BLOCK', code: 'label_mount_wrong' });
  });

  it('BLOCKs a photo chip with the wrong phrase and a chip with an extra phrase', () => {
    const chips = synthAttach([{ members: 3, chips: [0, 1] }]);
    expect(first(relabel(chips.input, sib(1, 1), 'Seçenek 1 · Zemin'))).toMatchObject({
      class: 'BLOCK',
      code: 'label_mount_wrong',
    });
    const wall = synthAttach([
      { members: 3, category: 'both', siblingMounts: ['wall', 'wall'], chips: [0, 1] },
    ]);
    expect(first(wall.input)).toMatchObject({ class: 'CREATE', label: 'Seçenek 1 · Duvara monte' });
    expect(first(relabel(wall.input, sib(1, 1), 'Seçenek 1 · Tavana monte'))).toMatchObject({
      class: 'BLOCK',
      code: 'label_mount_wrong',
    });
  });

  it('matches whole segments only: a word that merely contains a phrase is no phrase', () => {
    expect(first(relabel(mixed.input, sib(1, 2), 'Zeminrengi'))).toMatchObject({ class: 'CREATE' });
    expect(
      memberOf(planFamilyAttach(relabel(mixed.input, sib(1, 2), 'Zeminrengi')), sib(1, 2)),
    ).toMatchObject({
      class: 'CREATE',
    });
  });
});

describe('existing products are the union of every list of the snapshot', () => {
  const s = synthAttach([{ members: 4 }]);
  const pk = s.families[0]!.family.productKey;
  const row = (productId: string) => ({
    familyId: 'fam-existing',
    vendorId: 'syn-vendor-0001',
    members: [
      { productId: s.families[0]!.anchorProductId, label: 'Siyah', sortOrder: 0, isDefault: true },
      { productId, label: 'Beyaz', sortOrder: 1, isDefault: false },
    ],
  });

  it('a sibling that is attached (family member row) but missing from productIds and boundModels is id_taken, not a second CREATE', () => {
    const input = withFamilySnapshot(s.input, pk, (r) => ({
      ...r,
      family: row(attachProductId(sib(1, 1))),
    }));
    expect(input.snapshot!.productIds).toEqual([]);
    expect(first(input)).toMatchObject({ class: 'CONFLICT', code: 'id_taken' });
    // the others are unaffected, and the family is not packed
    const plan = planFamilyAttach(input);
    expect(familyOf(plan, 1).class).toBe('CONFLICT');
    expect(plan.chunks).toEqual([]);
  });

  it('another provenance model bound to the product id the sibling would get is id_taken', () => {
    const input = withBound(s.input, {
      'abo:model:OTHER': {
        sourceProductKey: synthProductKey(77),
        productId: attachProductId(sib(1, 1)),
        recordSha256: sha256('o'),
      },
    });
    expect(first(input)).toMatchObject({ class: 'CONFLICT', code: 'id_taken' });
  });

  it('an anchor product id counts as existing; a clean snapshot still plans CREATE', () => {
    const input = withBound(
      s.input,
      boundSibling(s.families[0]!, 0, { productId: s.families[0]!.anchorProductId }),
    );
    expect(first(input)).toMatchObject({ class: 'NOOP' });
    expect(first(s.input)).toMatchObject({ class: 'CREATE' });
  });
});

describe('counts', () => {
  it('members.CREATE counts only the CREATE members of packed families; the rest is counted apart', () => {
    const s = synthAttach([
      { members: 4 },
      { members: 4, siblingMounts: ['wall', 'floor', 'floor'] },
    ]);
    const plan = planFamilyAttach(s.input);
    expect(familyOf(plan, 1).class).toBe('ATTACH');
    expect(familyOf(plan, 2).class).toBe('BLOCK');
    expect(familyOf(plan, 2).members.filter((m) => m.class === 'CREATE')).toHaveLength(2);
    expect(plan.counts.members).toEqual({ CREATE: 3, NOOP: 0, STAGED: 0, CONFLICT: 0, BLOCK: 1 });
    expect(plan.counts.createInUnpackedFamilies).toBe(2);
    expect(plan.counts.mountDiffers).toEqual({ members: 1, create: 0 });
    expect(plan.counts.members.CREATE).toBe(plan.chunks.reduce((n, c) => n + c.created, 0));
    expect(plan.counts.waves.new.create).toBe(3);
    const clean = planFamilyAttach(synthAttach([{ members: 4 }]).input);
    expect(clean.counts.createInUnpackedFamilies).toBe(0);
    expect(clean.counts.members.CREATE).toBe(clean.chunks.reduce((n, c) => n + c.created, 0));
  });
});

describe('errors of the name and price helpers become a member BLOCK', () => {
  const s = synthAttach([{ members: 3 }, { members: 3 }]);

  it('an empty live anchor name blocks that family only, with the reason code', () => {
    const input = withFamilySnapshot(s.input, synthProductKey(1), (r) => ({
      ...r,
      anchor: { ...r.anchor!, name: '   ' },
    }));
    const plan = planFamilyAttach(input);
    expect(familyOf(plan, 1).members.map((m) => [m.class, m.code])).toEqual([
      ['BLOCK', 'sibling_name_anchor_empty'],
      ['BLOCK', 'sibling_name_anchor_empty'],
    ]);
    expect(familyOf(plan, 2).class).toBe('ATTACH');
    expect(attachPlanExitCode(plan)).toBe(2);
  });

  it('a label the name builder refuses, and an invalid price band', () => {
    expect(first(relabel(s.input, sib(1, 1), 'x'.repeat(41)))).toMatchObject({
      class: 'BLOCK',
      code: 'sibling_name_label_invalid',
    });
    const badBand: AttachPlanInput = {
      ...s.input,
      defaults: {
        ...SYN_DEFAULTS,
        leaves: {
          ...SYN_DEFAULTS.leaves,
          sehpa: { fixtureType: 'NONE', priceTry: { min: 0, max: 100 } },
        },
      },
    };
    expect(first(badBand)).toMatchObject({ class: 'BLOCK', code: 'price_band_invalid' });
  });

  it('an error that is not a known BLOCK reason is still a bug and still throws', () => {
    expect(() =>
      planFamilyAttach({ ...s.input, defaults: { ...SYN_DEFAULTS, leaves: {} } }),
    ).toThrow();
  });
});

describe('input checks', () => {
  it('checks the anchor product key like the siblings', () => {
    const s = synthAttach([{ members: 3 }]);
    const members = s.input.members.map((m) =>
      m.modelKey === sib(1, 0) ? { ...m, productKey: synthProductKey(9) } : m,
    );
    expect(() => planFamilyAttach({ ...s.input, members })).toThrow('attach_input_invalid');
  });
});

describe('a resume plan carves no new canary', () => {
  const specs = Array.from({ length: 30 }, () => ({ members: 3, wave: 'seeded' as const }));
  const s = synthAttach(specs);
  const fresh = planFamilyAttach(s.input);
  const canaryKeys = new Set(fresh.chunks[0]!.families);
  const applied = withBound(
    s.input,
    ...s.families
      .filter((f) => canaryKeys.has(f.family.productKey))
      .flatMap((f) => [boundSibling(f, 0), boundSibling(f, 1)]),
  );
  const resume = planFamilyAttach(applied);

  it('a fresh plan has a canary chunk 0', () => {
    expect(fresh.canary.alreadyRun).toBe(false);
    expect(fresh.chunks[0]).toMatchObject({ canary: true });
    expect(canaryKeys.size).toBeLessThan(30);
  });

  it('once the canary families are NOOP the remaining families are packed in ordinary chunks', () => {
    expect(resume.canary).toEqual({
      alreadyRun: true,
      wave: null,
      families: 0,
      created: 0,
      covered: [],
      uncovered: [],
    });
    expect(resume.chunks.every((c) => !c.canary)).toBe(true);
    expect(resume.chunks.flatMap((c) => c.families).sort()).toEqual(
      s.families
        .map((f) => f.family.productKey)
        .filter((k) => !canaryKeys.has(k))
        .sort(),
    );
    expect(
      resume.families
        .filter((f) => canaryKeys.has(f.productKey))
        .every((f) => f.class === 'NOOP' && f.chunk === null),
    ).toBe(true);
  });
});
