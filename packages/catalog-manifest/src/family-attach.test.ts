import { readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { perfBudget } from './testing/perfBudget';
import { sha256, stableJson } from './identity';
import { seedProductDefaults, uuid5 } from './seed-import';
import {
  attachFamilyId,
  attachPlanExitCode,
  attachProductId,
  CANARY_MAX_FAMILIES,
  CANARY_MAX_PRODUCTS,
  CHUNK_MAX_PRODUCTS,
  FamilyAttachPlanSchema,
  planFamilyAttach,
  type AttachPlanInput,
  type FamilyAttachPlan,
} from './family-attach';
import {
  boundSibling,
  SYN_DEFAULTS,
  SYN_INPUTS,
  synthAttach,
  synthModelKey,
  synthProductKey,
  withBound,
  withFamilySnapshot,
  withSnapshot,
  type SynthFamilySpec,
} from './testing/attach-synthetic';

const memberOf = (plan: FamilyAttachPlan, modelKey: string) =>
  plan.families.flatMap((f) => f.members).find((m) => m.modelKey === modelKey)!;
const familyOf = (plan: FamilyAttachPlan, n: number) =>
  plan.families.find((f) => f.productKey === synthProductKey(n))!;
const sib = (n: number, i: number) => synthModelKey(n, i);
/** One family of `members` models; returns the plan input and the first sibling's key. */
const one = (spec: SynthFamilySpec = { members: 3 }) => {
  const s = synthAttach([spec]);
  return { ...s, f: s.families[0]!, plan: planFamilyAttach(s.input) };
};
/** Re-plans after `mutate` and returns the first sibling (model index 1) and its family. */
function firstSibling(input: AttachPlanInput) {
  const plan = planFamilyAttach(input);
  const family = familyOf(plan, 1);
  return { plan, family, member: family.members.find((m) => m.modelKey === sib(1, 1))! };
}

describe('a healthy family: CREATE of every sibling, one family row, the anchor as default member', () => {
  const { plan, f } = one({ members: 4 });
  it('plans CREATE for the siblings and an ATTACH family that writes the family and the anchor membership', () => {
    const family = familyOf(plan, 1);
    expect(family).toMatchObject({
      class: 'ATTACH',
      code: null,
      wave: 'new',
      createdFamily: true,
      familyId: attachFamilyId(f.family.productKey),
      anchorProductId: f.anchorProductId,
      vendorId: 'syn-vendor-0001',
      created: 3,
      membersAfter: 4,
      chunk: 0,
    });
    expect(family.familyId).toBe(uuid5(`${f.family.productKey}:family`));
    expect(family.anchorMember).toEqual({
      productId: f.anchorProductId,
      label: 'Siyah',
      axis: 'COLOUR',
      colourHex: '#111111',
      sortOrder: 0,
      isDefault: true,
    });
    expect(family.members.map((m) => [m.sortOrder, m.class, m.label])).toEqual([
      [1, 'CREATE', 'Beyaz'],
      [2, 'CREATE', 'Gri'],
      [3, 'CREATE', 'Mavi'],
    ]);
  });

  it('derives identities, name, slug, price and attributes of a created sibling from the anchor as the snapshot has it', () => {
    const m = memberOf(plan, sib(1, 1));
    expect(m.productId).toBe(attachProductId(sib(1, 1)));
    expect(m.productId).toBe(uuid5(`${sib(1, 1)}:product`));
    expect(m.assetId).toBe(uuid5(`${sib(1, 1)}:asset:1`));
    expect(m.imageIds).toEqual(
      f.members[1]!.images.map((i) => uuid5(`${sib(1, 1)}:image:${i.sha256}`)),
    );
    expect(m.colours).toEqual(['beyaz']);
    expect(m.colourHex).toBe('#f5f5f5');
    expect(m.isDefault).toBe(false);
    const d = m.desired!;
    expect(d.name).toBe('Synthetic Article 1, Beyaz');
    expect(d.slug).toMatch(/^synthetic-article-1-beyaz-[0-9a-f]{8}$/);
    expect(d.slug.endsWith(sha256(sib(1, 1)).slice(0, 8))).toBe(true);
    // same size: the anchor's frozen import price, not a scaled one
    expect(d.price).toBe(seedProductDefaults(f.family.productKey, 'sehpa', SYN_DEFAULTS).price);
    expect(d).toMatchObject({
      categorySlug: 'sehpa',
      anchorType: 'FLOOR',
      fixtureType: 'NONE',
      width: 0.8,
      depth: 0.5,
      height: 0.6,
    });
    const pid = m.productId;
    expect(d.objectKeys.primary).toBe(`products/${pid}/assets/${m.assetId}.glb`);
    expect(d.objectKeys.mobile).toBe(`products/${pid}/assets/${m.assetId}.mobile.glb`);
    expect(d.objectKeys.images).toEqual(m.imageIds.map((id) => `products/${pid}/images/${id}.jpg`));
  });

  it('uploads the objects of the CREATE members only, sorted by key, one set per sibling', () => {
    expect(plan.uploadPlan).toHaveLength(3 * 4);
    const keys = plan.uploadPlan.map((o) => o.key);
    expect(keys).toEqual([...keys].sort());
    expect(new Set(keys).size).toBe(keys.length);
    for (const m of familyOf(plan, 1).members)
      for (const key of [
        m.desired!.objectKeys.primary,
        m.desired!.objectKeys.mobile,
        ...m.desired!.objectKeys.images,
      ])
        expect(keys).toContain(key);
    // nothing of the anchor
    expect(keys.some((k) => k.includes(f.anchorProductId))).toBe(false);
    expect(plan.uploadPlanSha256).toBe(sha256(stableJson(plan.uploadPlan)));
    expect(plan.uploadPlan.every((o) => /^[0-9a-f]{64}$/.test(o.sha256) && o.bytes > 0)).toBe(true);
  });

  it('is a valid plan shape with a digest over everything', () => {
    expect(FamilyAttachPlanSchema.parse(plan)).toEqual(plan);
    expect(plan.planSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(plan.counts.members).toEqual({ CREATE: 3, NOOP: 0, STAGED: 0, CONFLICT: 0, BLOCK: 0 });
    expect(plan.counts.families.ATTACH).toBe(1);
    expect(attachPlanExitCode(plan)).toBe(0);
  });
});

describe('member classes and codes (spec 9.3)', () => {
  const base = () => synthAttach([{ members: 3 }]);

  it('NOOP: a bound model with the same record sha (manual edits are kept), the family is NOOP', () => {
    const s = base();
    const input = withBound(
      s.input,
      boundSibling(s.families[0]!, 0),
      boundSibling(s.families[0]!, 1),
    );
    const plan = planFamilyAttach(input);
    expect(plan.families[0]!.class).toBe('NOOP');
    expect(plan.families[0]!.members.map((m) => m.class)).toEqual(['NOOP', 'NOOP']);
    expect(plan.families[0]!.created).toBe(0);
    expect(plan.families[0]!.chunk).toBeNull();
    expect(plan.uploadPlan).toEqual([]);
    expect(plan.chunks).toEqual([]);
    // the bound product id comes from provenance, not from the formula
    const other = withBound(
      s.input,
      boundSibling(s.families[0]!, 0, { productId: '11111111-1111-4111-8111-111111111111' }),
    );
    expect(memberOf(planFamilyAttach(other), sib(1, 1)).productId).toBe(
      '11111111-1111-4111-8111-111111111111',
    );
  });

  it('CONFLICT member_changed: a bound model whose record changed', () => {
    const s = base();
    const { member, family } = firstSibling(
      withBound(s.input, boundSibling(s.families[0]!, 0, { recordSha256: sha256('changed') })),
    );
    expect(member).toMatchObject({ class: 'CONFLICT', code: 'member_changed' });
    expect(family.class).toBe('CONFLICT');
  });

  it('CONFLICT member_foreign_binding: a model bound to another source product', () => {
    const s = base();
    const { member } = firstSibling(
      withBound(
        s.input,
        boundSibling(s.families[0]!, 0, { sourceProductKey: synthProductKey(999) }),
      ),
    );
    expect(member).toMatchObject({ class: 'CONFLICT', code: 'member_foreign_binding' });
  });

  it('CONFLICT id_taken / slug_taken: an unrelated row holds the deterministic id or slug, never adopted', () => {
    const s = base();
    const idTaken = firstSibling(
      withSnapshot(s.input, { productIds: [attachProductId(sib(1, 1))] }),
    );
    expect(idTaken.member).toMatchObject({ class: 'CONFLICT', code: 'id_taken' });
    const slug = planFamilyAttach(s.input).families[0]!.members[0]!.desired!.slug;
    const slugTaken = firstSibling(withSnapshot(s.input, { productSlugs: [slug] }));
    expect(slugTaken.member).toMatchObject({ class: 'CONFLICT', code: 'slug_taken' });
    // the other sibling is still a CREATE: the conflict is per member
    expect(slugTaken.family.members[1]!.class).toBe('CREATE');
    expect(slugTaken.family.class).toBe('CONFLICT');
  });

  it('CONFLICT family_id_taken / family_vendor_mismatch / family_anchor_not_member', () => {
    const s = base();
    const pk = s.families[0]!.family.productKey;
    expect(
      firstSibling(withSnapshot(s.input, { familyIds: [attachFamilyId(pk)] })).member,
    ).toMatchObject({ class: 'CONFLICT', code: 'family_id_taken' });
    const row = (vendorId: string, members: string[]) => ({
      familyId: 'f-existing',
      vendorId,
      members: members.map((productId, i) => ({
        productId,
        label: `L${i}`,
        sortOrder: i,
        isDefault: i === 0,
      })),
    });
    const anchorId = s.families[0]!.anchorProductId;
    expect(
      firstSibling(
        withFamilySnapshot(s.input, pk, (r) => ({ ...r, family: row('other-vendor', [anchorId]) })),
      ).member,
    ).toMatchObject({ class: 'CONFLICT', code: 'family_vendor_mismatch' });
    expect(
      firstSibling(
        withFamilySnapshot(s.input, pk, (r) => ({
          ...r,
          family: row('syn-vendor-0001', ['not-the-anchor']),
        })),
      ).member,
    ).toMatchObject({ class: 'CONFLICT', code: 'family_anchor_not_member' });
  });

  it('STAGED family_not_bound: no snapshot row, no source product, or an ambiguous anchor binding', () => {
    const s = base();
    const pk = s.families[0]!.family.productKey;
    for (const input of [
      withSnapshot(s.input, { families: {} }),
      withFamilySnapshot(s.input, pk, (r) => ({ ...r, sourceProductId: null })),
      withFamilySnapshot(s.input, pk, (r) => ({ ...r, anchorModelKeys: [] })),
      withFamilySnapshot(s.input, pk, (r) => ({
        ...r,
        anchorModelKeys: [s.families[0]!.family.anchor, 'abo:model:other'],
      })),
      withFamilySnapshot(s.input, pk, (r) => ({ ...r, anchor: null })),
    ]) {
      const { plan, family, member } = firstSibling(input);
      expect(member).toMatchObject({ class: 'STAGED', code: 'family_not_bound' });
      expect(family).toMatchObject({
        class: 'STAGED',
        code: 'family_not_bound',
        anchorProductId: null,
        vendorId: null,
        familyId: null,
        createdFamily: false,
        anchorMember: null,
        chunk: null,
      });
      expect(plan.uploadPlan).toEqual([]);
      expect(attachPlanExitCode(plan)).toBe(0);
    }
  });

  it('STAGED anchor_withdrawn: deleted, taken down or vendor not APPROVED', () => {
    const s = base();
    const pk = s.families[0]!.family.productKey;
    for (const patch of [{ deleted: true }, { takenDown: true }, { vendorStatus: 'SUSPENDED' }]) {
      const input = withFamilySnapshot(s.input, pk, (r) => ({
        ...r,
        anchor: { ...r.anchor!, ...patch },
      }));
      expect(firstSibling(input).member).toMatchObject({
        class: 'STAGED',
        code: 'anchor_withdrawn',
      });
    }
  });

  it('STAGED anchor_inactive (OD-3): new siblings wait, already attached ones are untouched, the withheld count is reported', () => {
    const s = synthAttach([{ members: 4 }]);
    const pk = s.families[0]!.family.productKey;
    const input = withBound(
      withFamilySnapshot(s.input, pk, (r) => ({
        ...r,
        anchor: { ...r.anchor!, status: 'INACTIVE' },
      })),
      boundSibling(s.families[0]!, 0),
    );
    const plan = planFamilyAttach(input);
    expect(plan.families[0]!.members.map((m) => [m.class, m.code])).toEqual([
      ['NOOP', null],
      ['STAGED', 'anchor_inactive'],
      ['STAGED', 'anchor_inactive'],
    ]);
    expect(plan.counts.withheldAnchorInactive).toBe(2);
    expect(plan.families[0]!.class).toBe('STAGED');
    expect(plan.counts.codes['STAGED:anchor_inactive']).toBe(2);
    expect(plan.uploadPlan).toEqual([]);
  });

  it('STAGED anchor_not_object (05v-6c): a non-OBJECT or bundle anchor can never take family members (the deferred trigger would fail the chunk)', () => {
    const s = base();
    const pk = s.families[0]!.family.productKey;
    for (const patch of [{ kind: 'SURFACE' }, { isBundle: true }]) {
      const input = withFamilySnapshot(s.input, pk, (r) => ({
        ...r,
        anchor: { ...r.anchor!, ...patch },
      }));
      expect(firstSibling(input).member).toMatchObject({
        class: 'STAGED',
        code: 'anchor_not_object',
      });
    }
  });

  it('STAGED family_category_diverged: the anchor now lives in another category than expected', () => {
    const s = base();
    const pk = s.families[0]!.family.productKey;
    const input = withFamilySnapshot(s.input, pk, (r) => ({
      ...r,
      anchor: { ...r.anchor!, categorySlug: 'duvar-rafi' },
    }));
    expect(firstSibling(input).member).toMatchObject({
      class: 'STAGED',
      code: 'family_category_diverged',
    });
  });

  it('member-level hold label_indistinguishable: the held sibling waits, the rest of the family attaches', () => {
    const { plan } = one({ members: 4, chips: [0, 1], held: [1] });
    const family = familyOf(plan, 1);
    expect(family.members.map((m) => [m.label, m.class, m.code, m.photoChip])).toEqual([
      ['Seçenek 1', 'CREATE', null, true],
      ['Seçenek 2', 'STAGED', 'label_indistinguishable', true],
      ['Mavi', 'CREATE', null, false],
    ]);
    expect(family.class).toBe('ATTACH');
    expect(family.created).toBe(2);
    // photo-chip members are normal CREATE members with an ordinal label and axis OTHER
    expect(family.members[0]).toMatchObject({ axis: 'OTHER', colourHex: null, colours: [] });
  });

  it('a held member is not created but a bound held member stays NOOP', () => {
    const s = synthAttach([{ members: 3, chips: [0], held: [0] }]);
    const plan = planFamilyAttach(withBound(s.input, boundSibling(s.families[0]!, 0)));
    expect(plan.families[0]!.members[0]).toMatchObject({ class: 'NOOP' });
  });

  it('BLOCK placement_anchor_not_allowed: the sibling own mount is not admitted by the rule or the role table', () => {
    const { member, family } = firstSibling(
      synthAttach([{ members: 3, siblingMounts: ['wall', 'floor'] }]).input,
    );
    expect(member).toMatchObject({ class: 'BLOCK', code: 'placement_anchor_not_allowed' });
    expect(family.class).toBe('BLOCK');
    expect(family.members[1]!.class).toBe('CREATE');
    expect(
      attachPlanExitCode(
        planFamilyAttach(synthAttach([{ members: 3, siblingMounts: ['wall'] }]).input),
      ),
    ).toBe(2);
  });

  it('BLOCK placement_rule_missing / category_unusable / plan_vendor_free_missing', () => {
    const s = synthAttach([{ members: 3 }]);
    expect(firstSibling(withSnapshot(s.input, { placementRules: {} })).member).toMatchObject({
      class: 'BLOCK',
      code: 'placement_rule_missing',
    });
    for (const categories of [
      {},
      { sehpa: { leaf: false, active: true } },
      { sehpa: { leaf: true, active: false } },
    ])
      expect(firstSibling(withSnapshot(s.input, { categories })).member).toMatchObject({
        class: 'BLOCK',
        code: 'category_unusable',
      });
    expect(firstSibling(withSnapshot(s.input, { vendorFreePlan: false })).member).toMatchObject({
      class: 'BLOCK',
      code: 'plan_vendor_free_missing',
    });
  });

  it('BLOCK mobile_derivation_pending, resolved by the staged derived mobile file', () => {
    const s = synthAttach([{ members: 3 }]);
    const members = s.input.members.map((m) =>
      m.modelKey === sib(1, 1) ? { ...m, mobile: null } : m,
    );
    const pending = firstSibling({ ...s.input, members });
    expect(pending.member).toMatchObject({ class: 'BLOCK', code: 'mobile_derivation_pending' });
    const derivedMobile = { [sib(1, 1)]: { sha256: sha256('derived'), bytes: 321 } };
    const resolved = planFamilyAttach({ ...s.input, members, derivedMobile });
    expect(memberOf(resolved, sib(1, 1)).class).toBe('CREATE');
    const mobileKey = memberOf(resolved, sib(1, 1)).desired!.objectKeys.mobile;
    expect(resolved.uploadPlan.find((o) => o.key === mobileKey)).toMatchObject({
      sha256: sha256('derived'),
      bytes: 321,
    });
  });

  it('BLOCK price_area_invalid: a non-finite face-area ratio stops the plan, no price is guessed', () => {
    const s = synthAttach([{ members: 2, scale: [2] }]);
    const members = s.input.members.map((m) =>
      m.modelKey === sib(1, 0)
        ? { ...m, dimensions: { width: 1e-200, depth: 1e-200, height: 0.6 } }
        : m,
    );
    expect(firstSibling({ ...s.input, members }).member).toMatchObject({
      class: 'BLOCK',
      code: 'price_area_invalid',
    });
  });

  it('BLOCK label_mount_missing: a mount-differing member whose label does not name its mount', () => {
    const s = synthAttach([{ members: 2, category: 'both', siblingMounts: ['wall'] }]);
    expect(firstSibling(s.input).member.class).toBe('CREATE');
    const labels = {
      ...s.input.labels,
      families: s.input.labels.families.map((f) => ({
        ...f,
        members: f.members.map((m) => (m.modelKey === sib(1, 1) ? { ...m, label: 'Beyaz' } : m)),
      })),
    };
    expect(firstSibling({ ...s.input, labels }).member).toMatchObject({
      class: 'BLOCK',
      code: 'label_mount_missing',
    });
  });

  it('a missing member source or label stops the plan; an anchor outside the families is a STOP', () => {
    const s = synthAttach([{ members: 3 }]);
    expect(() => planFamilyAttach({ ...s.input, members: s.input.members.slice(1) })).toThrow(
      'attach_member_source_missing',
    );
    expect(() =>
      planFamilyAttach({ ...s.input, labels: { ...s.input.labels, families: [] } }),
    ).toThrow('attach_labels_missing');
    expect(() =>
      planFamilyAttach({ ...s.input, members: [...s.input.members, s.input.members[0]!] }),
    ).toThrow('attach_input_invalid');
  });
});

describe('anchor authority', () => {
  it('STOPs the whole plan with anchor_mismatch when the side file anchor differs from the provenance anchor', () => {
    const s = synthAttach([{ members: 3 }, { members: 3 }]);
    const input = withFamilySnapshot(s.input, synthProductKey(2), (r) => ({
      ...r,
      anchorModelKeys: [sib(2, 1)],
    }));
    expect(() => planFamilyAttach(input)).toThrow(`anchor_mismatch:${synthProductKey(2)}`);
  });

  it('never re-evaluates the ranking: a sibling that would out-rank the anchor changes nothing', () => {
    const s = synthAttach([{ members: 3 }]);
    const ranked = {
      ...s.input,
      members: s.input.members.map((m) =>
        m.modelKey === sib(1, 1) ? { ...m, primary: { ...m.primary, triangles: 999_999 } } : m,
      ),
    };
    const a = planFamilyAttach(s.input);
    const b = planFamilyAttach(ranked);
    expect(b.families[0]!.anchorModelKey).toBe(sib(1, 0));
    expect(b.planSha256).toBe(a.planSha256);
  });
});

describe('owner Q9: a mount-differing sibling is a normal CREATE', () => {
  const s = synthAttach([
    { members: 3, category: 'both', siblingMounts: ['wall', 'floor'], scale: [2, 2] },
  ]);
  const plan = planFamilyAttach(s.input);
  const family = familyOf(plan, 1);
  it('keeps its own anchor_type, the unscaled anchor price and a label with the mount phrase', () => {
    const wall = family.members.find((m) => m.modelKey === sib(1, 1))!;
    expect(wall).toMatchObject({ class: 'CREATE', mount: 'wall', mountDiffers: true });
    expect(wall.label).toContain('Duvara monte');
    expect(wall.desired).toMatchObject({ anchorType: 'WALL', categorySlug: 'kutu-sepet' });
    const importPrice = seedProductDefaults(
      s.families[0]!.family.productKey,
      'kutu-sepet',
      SYN_DEFAULTS,
    ).price;
    // twice the width but another mount: the face areas are not comparable, so the price is NOT scaled
    expect(wall.desired!.price).toBe(importPrice);
    // the same-mount sibling of twice the width is scaled
    const floor = family.members.find((m) => m.modelKey === sib(1, 2))!;
    expect(floor.mountDiffers).toBe(false);
    expect(floor.desired!.anchorType).toBe('FLOOR');
    expect(floor.desired!.price).toBeGreaterThan(importPrice);
  });

  it('counts the mount-differing members', () => {
    expect(plan.counts.mountDiffers).toEqual({ members: 1, create: 1 });
  });

  it('a photo chip of a mount-differing sibling carries the mount phrase in its label', () => {
    const chip = synthAttach([
      { members: 3, category: 'both', siblingMounts: ['wall', 'wall'], chips: [0, 1] },
    ]);
    const p = planFamilyAttach(chip.input);
    expect(familyOf(p, 1).members.map((m) => m.label)).toEqual([
      'Seçenek 1 · Duvara monte',
      'Seçenek 2 · Duvara monte',
    ]);
    expect(familyOf(p, 1).members.every((m) => m.class === 'CREATE' && m.photoChip)).toBe(true);
  });
});

describe('family-level BLOCKs', () => {
  const rowOf = (
    productId: string,
    others: number,
    labels: (i: number) => string = (i) => `Eski ${i}`,
  ) => ({
    familyId: 'fam-existing',
    vendorId: 'syn-vendor-0001',
    members: [
      { productId, label: 'Siyah', sortOrder: 0, isDefault: true },
      ...Array.from({ length: others }, (_, i) => ({
        productId: `foreign-${i}`,
        label: labels(i),
        sortOrder: i + 1,
        isDefault: false,
      })),
    ],
  });

  it('family_too_large counts members AFTER the attach: 40 passes, 41 BLOCKs every CREATE member', () => {
    const s = synthAttach([{ members: 5 }]); // 4 siblings
    const pk = s.families[0]!.family.productKey;
    const ok = planFamilyAttach(
      withFamilySnapshot(s.input, pk, (r) => ({ ...r, family: rowOf(r.anchor!.productId, 35) })),
    );
    expect(ok.families[0]).toMatchObject({
      class: 'ATTACH',
      membersAfter: 40,
      createdFamily: false,
      anchorMember: null,
    });
    const tooLarge = planFamilyAttach(
      withFamilySnapshot(s.input, pk, (r) => ({ ...r, family: rowOf(r.anchor!.productId, 36) })),
    );
    expect(tooLarge.families[0]!.class).toBe('BLOCK');
    expect(
      tooLarge.families[0]!.members.every(
        (m) => m.class === 'BLOCK' && m.code === 'family_too_large',
      ),
    ).toBe(true);
    expect(tooLarge.families[0]!.members.every((m) => m.desired === null)).toBe(true);
    expect(tooLarge.uploadPlan).toEqual([]);
    // an attached sibling that is already a member is not counted twice
    const attached = withBound(
      withFamilySnapshot(s.input, pk, (r) => ({
        ...r,
        family: {
          ...rowOf(r.anchor!.productId, 35),
          members: [
            ...rowOf(r.anchor!.productId, 35).members,
            {
              productId: attachProductId(sib(1, 1)),
              label: 'Beyaz',
              sortOrder: 1,
              isDefault: false,
            },
          ],
        },
      })),
      boundSibling(s.families[0]!, 0),
    );
    expect(planFamilyAttach(attached).families[0]!.class).toBe('ATTACH');
    expect(planFamilyAttach(attached).families[0]!.membersAfter).toBe(40);
  });

  it('a full 40-member family from nothing: 39 siblings plus the anchor is allowed', () => {
    const plan = planFamilyAttach(synthAttach([{ members: 40 }]).input);
    expect(plan.families[0]).toMatchObject({ class: 'ATTACH', created: 39, membersAfter: 40 });
  });

  it('variant_label_collision: duplicate labels, including the labels of members that already exist', () => {
    const s = synthAttach([{ members: 3 }]);
    const pk = s.families[0]!.family.productKey;
    const plan = planFamilyAttach(
      withFamilySnapshot(s.input, pk, (r) => ({
        ...r,
        family: rowOf(r.anchor!.productId, 1, () => 'Beyaz'),
      })),
    );
    const members = plan.families[0]!.members;
    expect(members.map((m) => [m.label, m.class, m.code])).toEqual([
      ['Beyaz', 'BLOCK', 'variant_label_collision'],
      ['Gri', 'CREATE', null],
    ]);
    // two new members with the same label collide with each other
    const same = {
      ...s.input,
      labels: {
        ...s.input.labels,
        families: s.input.labels.families.map((f) => ({
          ...f,
          members: f.members.map((m) => (m.sortOrder === 2 ? { ...m, label: 'Beyaz' } : m)),
        })),
      },
    };
    expect(planFamilyAttach(same).families[0]!.members.map((m) => m.code)).toEqual([
      'variant_label_collision',
      'variant_label_collision',
    ]);
    // the anchor of a family that does not exist yet takes part as well
    const anchorLabel = {
      ...s.input,
      labels: {
        ...s.input.labels,
        families: s.input.labels.families.map((f) => ({
          ...f,
          members: f.members.map((m) => (m.sortOrder === 1 ? { ...m, label: 'Siyah' } : m)),
        })),
      },
    };
    expect(planFamilyAttach(anchorLabel).families[0]!.members[0]).toMatchObject({
      class: 'BLOCK',
      code: 'variant_label_collision',
    });
  });
});

describe('attach to an existing family and single-model families', () => {
  it('uses the existing family row and writes no anchor membership', () => {
    const s = synthAttach([{ members: 3 }]);
    const pk = s.families[0]!.family.productKey;
    const plan = planFamilyAttach(
      withFamilySnapshot(s.input, pk, (r) => ({
        ...r,
        family: {
          familyId: 'fam-existing',
          vendorId: 'syn-vendor-0001',
          members: [
            { productId: r.anchor!.productId, label: 'Standart', sortOrder: 0, isDefault: true },
          ],
        },
      })),
    );
    expect(plan.families[0]).toMatchObject({
      class: 'ATTACH',
      familyId: 'fam-existing',
      createdFamily: false,
      anchorMember: null,
      membersAfter: 3,
    });
  });

  it('skips single-model families: they belong to wave 1 and are not part of the plan', () => {
    const s = synthAttach([{ members: 1 }, { members: 2 }, { members: 1 }]);
    const plan = planFamilyAttach(s.input);
    expect(plan.families).toHaveLength(1);
    expect(plan.counts.skippedSingleModelFamilies).toBe(2);
  });
});

describe('determinism and sensitivity of planSha256', () => {
  const specs: SynthFamilySpec[] = [
    { members: 4 },
    { members: 3, category: 'both', siblingMounts: ['wall', 'floor'] },
    { members: 2, wave: 'seeded', chips: [0] },
  ];
  const s = synthAttach(specs);
  const base = planFamilyAttach(s.input).planSha256;

  it('is independent of the order of families, members, labels and snapshot id lists', () => {
    const shuffled: AttachPlanInput = {
      ...s.input,
      families: [...s.input.families].reverse(),
      members: [...s.input.members].reverse(),
      labels: {
        ...s.input.labels,
        families: [...s.input.labels.families].reverse(),
      },
      snapshot: {
        ...s.input.snapshot!,
        productIds: ['z', 'a'],
        productSlugs: ['y', 'b'],
      },
    };
    const reordered = planFamilyAttach(shuffled);
    expect(reordered.planSha256).toBe(
      planFamilyAttach({
        ...shuffled,
        snapshot: { ...shuffled.snapshot!, productIds: ['a', 'z'], productSlugs: ['b', 'y'] },
      }).planSha256,
    );
    expect(reordered.families.map((f) => f.productKey)).toEqual(
      [...reordered.families.map((f) => f.productKey)].sort(),
    );
  });

  it('is sensitive to every input digest', () => {
    for (const key of Object.keys(SYN_INPUTS) as Array<keyof typeof SYN_INPUTS>) {
      const changed = planFamilyAttach({
        ...s.input,
        inputs: { ...SYN_INPUTS, [key]: sha256(`other-${key}`) },
      });
      expect(changed.planSha256, key).not.toBe(base);
    }
  });

  it('is sensitive to classes, labels, record shas, snapshot facts and defaults', () => {
    const variants: Array<[string, AttachPlanInput]> = [
      ['bound sibling', withBound(s.input, boundSibling(s.families[0]!, 0))],
      [
        'changed record',
        {
          ...s.input,
          members: s.input.members.map((m) =>
            m.modelKey === sib(1, 1) ? { ...m, recordSha256: sha256('x') } : m,
          ),
        },
      ],
      [
        'label',
        {
          ...s.input,
          labels: {
            ...s.input.labels,
            families: s.input.labels.families.map((f, i) =>
              i === 0
                ? {
                    ...f,
                    members: f.members.map((m) => (m.sortOrder === 1 ? { ...m, label: 'Kum' } : m)),
                  }
                : f,
            ),
          },
        },
      ],
      [
        'anchor name',
        withFamilySnapshot(s.input, synthProductKey(1), (r) => ({
          ...r,
          anchor: { ...r.anchor!, name: 'Renamed' },
        })),
      ],
      [
        'vendor id',
        withFamilySnapshot(s.input, synthProductKey(1), (r) => ({
          ...r,
          anchor: { ...r.anchor!, vendorId: 'v2' },
        })),
      ],
      [
        'defaults',
        {
          ...s.input,
          defaults: {
            ...SYN_DEFAULTS,
            leaves: {
              ...SYN_DEFAULTS.leaves,
              sehpa: { fixtureType: 'NONE', priceTry: { min: 600, max: 5000 } },
            },
          },
        },
      ],
      [
        'wave',
        {
          ...s.input,
          families: s.input.families.map((f, i) =>
            i === 0 ? { ...f, wave: 'seeded' as const } : f,
          ),
        },
      ],
    ];
    for (const [name, input] of variants)
      expect(planFamilyAttach(input).planSha256, name).not.toBe(base);
  });

  it('is stable: the same input gives the same plan twice', () => {
    expect(stableJson(planFamilyAttach(s.input))).toBe(stableJson(planFamilyAttach(s.input)));
  });
});

describe('names and slugs', () => {
  it('gives same-named siblings of different families distinct slugs (the model key suffix)', () => {
    const s = synthAttach([{ members: 3 }, { members: 3 }], {
      tweak: (f) => {
        f.snapshot.anchor!.name = 'Same Name';
      },
    });
    const plan = planFamilyAttach(s.input);
    const slugs = plan.families.flatMap((f) => f.members.map((m) => m.desired!.slug));
    expect(new Set(slugs).size).toBe(slugs.length);
    expect(plan.families[0]!.members[0]!.desired!.name).toBe(
      plan.families[1]!.members[0]!.desired!.name,
    );
  });

  it('never changes an anchor or an existing sibling name: a renamed anchor only affects later siblings', () => {
    const s = synthAttach([{ members: 3 }]);
    const pk = s.families[0]!.family.productKey;
    const first = planFamilyAttach(withBound(s.input, boundSibling(s.families[0]!, 0)));
    const renamed = planFamilyAttach(
      withBound(
        withFamilySnapshot(s.input, pk, (r) => ({
          ...r,
          anchor: { ...r.anchor!, name: 'Renamed' },
        })),
        boundSibling(s.families[0]!, 0),
      ),
    );
    expect(first.families[0]!.members[0]).toMatchObject({ class: 'NOOP', desired: null });
    expect(renamed.families[0]!.members[0]).toMatchObject({ class: 'NOOP', desired: null });
    expect(renamed.families[0]!.members[1]!.desired!.name).toBe('Renamed, Gri');
  });
});

describe('labels are stable under a partial attach', () => {
  it('the remaining members keep their sort order, labels, ids and rows when some siblings are already attached', () => {
    const s = synthAttach([{ members: 6 }]);
    const full = planFamilyAttach(s.input).families[0]!;
    const partial = planFamilyAttach(
      withBound(s.input, boundSibling(s.families[0]!, 0), boundSibling(s.families[0]!, 2)),
    ).families[0]!;
    expect(partial.members.map((m) => m.class)).toEqual([
      'NOOP',
      'CREATE',
      'NOOP',
      'CREATE',
      'CREATE',
    ]);
    for (const m of partial.members) {
      const f = full.members.find((x) => x.modelKey === m.modelKey)!;
      expect({ ...m, class: null, code: null, desired: null }).toEqual({
        ...f,
        class: null,
        code: null,
        desired: null,
      });
      if (m.class === 'CREATE') expect(m.desired).toEqual(f.desired);
    }
    expect(partial.created).toBe(3);
    expect(partial.createdFamily).toBe(true);
  });
});

describe('waves, canary and chunking', () => {
  const colour = (
    members: number,
    wave: 'seeded' | 'new',
    extra: Partial<SynthFamilySpec> = {},
  ): SynthFamilySpec => ({ members, wave, ...extra });

  function chunkInvariants(plan: FamilyAttachPlan) {
    const attach = plan.families.filter((f) => f.class === 'ATTACH');
    const packed = plan.chunks.flatMap((c) => c.families);
    // every ATTACH family sits in exactly one chunk and never anywhere else; a family is never split
    expect([...packed].sort()).toEqual(attach.map((f) => f.productKey).sort());
    expect(new Set(packed).size).toBe(packed.length);
    plan.chunks.forEach((chunk, index) => {
      expect(chunk.index).toBe(index);
      expect(chunk.of).toBe(plan.chunks.length);
      expect(chunk.canary).toBe(index === 0 && !plan.canary.alreadyRun);
      const families = chunk.families.map((k) => plan.families.find((f) => f.productKey === k)!);
      expect(families.every((f) => f.wave === chunk.wave && f.chunk === index)).toBe(true);
      expect(chunk.created).toBe(families.reduce((n, f) => n + f.created, 0));
      expect(chunk.created).toBeLessThanOrEqual(
        index === 0 ? CANARY_MAX_PRODUCTS : CHUNK_MAX_PRODUCTS,
      );
    });
    // seeded chunks come first, waves never interleave
    const waves = plan.chunks.map((c) => c.wave);
    expect(waves).toEqual([...waves].sort((a, b) => (a === b ? 0 : a === 'seeded' ? -1 : 1)));
    return attach;
  }

  it('packs whole families up to 500 new products per chunk, seeded wave first, waves never mixed', () => {
    const specs = [
      ...Array.from({ length: 100 }, () => colour(5, 'seeded')), // 4 creates each
      ...Array.from({ length: 100 }, () => colour(9, 'new')), // 8 creates each
    ];
    const plan = planFamilyAttach(synthAttach(specs).input);
    chunkInvariants(plan);
    expect(plan.counts.waves).toEqual({
      seeded: { families: 100, create: 400 },
      new: { families: 100, create: 800 },
    });
    const [canary, ...rest] = plan.chunks;
    expect(canary!.wave).toBe('seeded');
    expect(canary!.created).toBeLessThanOrEqual(100);
    expect(canary!.families.length).toBeLessThanOrEqual(CANARY_MAX_FAMILIES);
    // the rest of the seeded wave is one chunk of 300, the new wave takes 2 chunks (62 families = 496, then 38)
    expect(rest.map((c) => [c.wave, c.created])).toEqual([
      ['seeded', 400 - canary!.created],
      ['new', 496],
      ['new', 304],
    ]);
    expect(plan.chunks).toHaveLength(4);
    // a family is packed in whole: no chunk exceeds 500 even though 504 would fit a split family
    expect(Math.max(...rest.map((c) => c.created))).toBeLessThanOrEqual(CHUNK_MAX_PRODUCTS);
  });

  it('starts with the new wave when no seeded family needs an attach', () => {
    const plan = planFamilyAttach(synthAttach([colour(3, 'new'), colour(3, 'new')]).input);
    chunkInvariants(plan);
    expect(plan.chunks[0]).toMatchObject({ wave: 'new', canary: true });
    expect(plan.canary.wave).toBe('new');
  });

  it('has no chunks and an empty canary when nothing is to be created', () => {
    const plan = planFamilyAttach(synthAttach([{ members: 1 }]).input);
    expect(plan.chunks).toEqual([]);
    expect(plan.canary).toEqual({
      alreadyRun: false,
      wave: null,
      families: 0,
      created: 0,
      covered: [],
      uncovered: [],
    });
  });

  it('stratifies the canary: one family per axis class, photo-chip family and import mount present in the first wave, plus a mount-differing one', () => {
    const filler = Array.from({ length: 200 }, () => colour(3, 'seeded')); // COLOUR / floor
    const special: SynthFamilySpec[] = [
      colour(3, 'seeded', { axis: 'SIZE' }),
      colour(3, 'seeded', { axis: 'COLOUR_SIZE' }),
      colour(3, 'seeded', { axis: 'MATERIAL' }),
      colour(3, 'seeded', { axis: 'COLOUR_MATERIAL_SIZE' }),
      colour(3, 'seeded', { chips: [0] }),
      colour(3, 'seeded', { category: 'wall' }),
      colour(3, 'seeded', { category: 'both', siblingMounts: ['wall', 'wall'] }),
    ];
    const s = synthAttach([...filler, ...special]);
    const plan = planFamilyAttach(s.input);
    chunkInvariants(plan);
    expect(plan.canary.uncovered).toEqual([]);
    expect(plan.canary.covered).toEqual(
      expect.arrayContaining([
        'axis:COLOUR',
        'axis:SIZE',
        'axis:COLOUR_SIZE',
        'axis:MATERIAL',
        'axis:COLOUR_MATERIAL_SIZE',
        'photo',
        'mount:floor',
        'mount:wall',
        'mountDiffers',
      ]),
    );
    const canaryFamilies = new Set(plan.chunks[0]!.families);
    // the six families that alone carry a stratum are in chunk 0 (the wall-only family is redundant: the mount-differing one also covers `mount:wall`)
    for (const n of [201, 202, 203, 204, 205, 207])
      expect(canaryFamilies.has(synthProductKey(n)), `special family ${n}`).toBe(true);
    expect(canaryFamilies.has(synthProductKey(206))).toBe(false);
    expect(plan.canary.families).toBeLessThanOrEqual(CANARY_MAX_FAMILIES);
    expect(plan.canary.created).toBe(plan.chunks[0]!.created);
    // strata are chosen in the first wave only
    const second = synthAttach([...filler.slice(0, 5), colour(3, 'new', { axis: 'SIZE' })]);
    expect(planFamilyAttach(second.input).chunks[0]!.families).not.toContain(synthProductKey(6));
  });

  it('fills the canary up in sha256(productKey) order to 25 families', () => {
    const s = synthAttach(Array.from({ length: 80 }, () => colour(3, 'seeded')));
    const plan = planFamilyAttach(s.input);
    expect(plan.chunks[0]!.families).toHaveLength(CANARY_MAX_FAMILIES);
    // a single stratum is covered by the first family in hash order; the rest follow that order
    const hashOrder = s.families
      .map((f) => f.family.productKey)
      .sort((a, b) => (sha256(a) < sha256(b) ? -1 : 1));
    expect([...plan.chunks[0]!.families].sort()).toEqual(
      hashOrder.slice(0, CANARY_MAX_FAMILIES).sort(),
    );
  });

  it('respects the 100-product cap and reports the strata it could not fit', () => {
    const big = (axis: SynthFamilySpec['axis']) => colour(40, 'seeded', { axis }); // 39 creates each
    const s = synthAttach([big('SIZE'), big('MATERIAL'), big('COLOUR_SIZE'), colour(3, 'seeded')]);
    const plan = planFamilyAttach(s.input);
    expect(plan.chunks[0]!.created).toBeLessThanOrEqual(CANARY_MAX_PRODUCTS);
    expect(plan.canary.uncovered.length).toBeGreaterThan(0);
    chunkInvariants(plan);
  });

  it('does not pack families with a BLOCK or CONFLICT member', () => {
    const s = synthAttach([{ members: 3 }, { members: 3 }]);
    const plan = planFamilyAttach(
      withSnapshot(s.input, { productIds: [attachProductId(sib(2, 1))] }),
    );
    expect(familyOf(plan, 2).class).toBe('CONFLICT');
    expect(familyOf(plan, 2).chunk).toBeNull();
    expect(plan.chunks.flatMap((c) => c.families)).toEqual([synthProductKey(1)]);
    // the upload plan covers only the packed family
    expect(plan.uploadPlan.every((o) => !o.key.includes(attachProductId(sib(2, 2))))).toBe(true);
    expect(attachPlanExitCode(plan)).toBe(3);
  });
});

describe('exit codes', () => {
  it('BLOCK is 2, CONFLICT 3, STAGED and clean plans 0', () => {
    const clean = synthAttach([{ members: 3 }]);
    expect(attachPlanExitCode(planFamilyAttach(clean.input))).toBe(0);
    expect(attachPlanExitCode(planFamilyAttach(withSnapshot(clean.input, { families: {} })))).toBe(
      0,
    );
    expect(
      attachPlanExitCode(planFamilyAttach(withSnapshot(clean.input, { vendorFreePlan: false }))),
    ).toBe(2);
    expect(
      attachPlanExitCode(
        planFamilyAttach(withSnapshot(clean.input, { productIds: [attachProductId(sib(1, 1))] })),
      ),
    ).toBe(3);
  });
});

describe('synthetic scale: 1,200 families', () => {
  it('plans 1,200 families (30 multi-member, 5 attached to an existing family) with stable, bounded chunks', () => {
    const specs: SynthFamilySpec[] = Array.from({ length: 1200 }, (_, i) => {
      if (i < 30) return { members: 2 + (i % 9), wave: i % 2 === 0 ? 'seeded' : 'new' };
      return { members: 1 };
    });
    const s = synthAttach(specs);
    const existing = [0, 1, 2, 3, 4].reduce<AttachPlanInput>(
      (input, i) =>
        withFamilySnapshot(input, synthProductKey(i + 1), (r) => ({
          ...r,
          family: {
            familyId: `fam-existing-${i}`,
            vendorId: 'syn-vendor-0001',
            members: [
              { productId: r.anchor!.productId, label: 'Standart', sortOrder: 0, isDefault: true },
            ],
          },
        })),
      s.input,
    );
    const t0 = performance.now();
    const plan = planFamilyAttach(existing);
    const ms = performance.now() - t0;
    expect(plan.counts.skippedSingleModelFamilies).toBe(1170);
    expect(plan.families).toHaveLength(30);
    expect(plan.families.filter((f) => !f.createdFamily && f.class === 'ATTACH')).toHaveLength(5);
    expect(plan.counts.families.ATTACH).toBe(30);
    expect(plan.chunks.length).toBeGreaterThanOrEqual(2);
    expect(plan.planSha256).toBe(planFamilyAttach(existing).planSha256);
    expect(ms).toBeLessThan(perfBudget(5000));
  });

  it('plans 1,600 families of 2-4 models (4,800 models, the size of the real wave) in a bounded time', () => {
    const specs: SynthFamilySpec[] = Array.from({ length: 1600 }, (_, i) => ({
      members: 2 + (i % 3),
      wave: i % 3 === 0 ? 'seeded' : 'new',
    }));
    const s = synthAttach(specs);
    const t0 = performance.now();
    const plan = planFamilyAttach(s.input);
    const ms = performance.now() - t0;
    expect(plan.counts.members.CREATE).toBe(specs.reduce((n, spec) => n + spec.members - 1, 0));
    expect(plan.uploadPlan.length).toBe(plan.counts.members.CREATE * 4);
    expect(plan.chunks.every((c) => c.created <= CHUNK_MAX_PRODUCTS)).toBe(true);
    expect(ms).toBeLessThan(perfBudget(20_000));
  }, perfBudget(60_000));
});

describe('golden plan (fixtures/family-attach-golden-v1)', () => {
  // A small resume plan (one sibling already attached) that exercises every outcome once: a created family with a mount-differing photo chip, a partially attached family
  // under an inactive anchor, a family with a held member and an unbound family. Regenerate with UPDATE_GOLDEN=1 and review the diff.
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
    // a BLOCK member (a wall sibling in a floor-only category) and a CONFLICT member (a bound sibling whose record changed):
    // both families are not packed, so their other CREATE member is counted apart and has no upload
    { members: 3, wave: 'new', siblingMounts: ['wall', 'floor'] },
    { members: 3, wave: 'new' },
  ];
  const s = synthAttach(specs);
  const input = withFamilySnapshot(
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
  const plan = planFamilyAttach(input);
  const path = new URL('./fixtures/family-attach-golden-v1/plan.json', import.meta.url);
  if (process.env.UPDATE_GOLDEN === '1') writeFileSync(path, JSON.stringify(plan, null, 2) + '\n');
  it('matches the committed golden plan, digest included', () => {
    expect(plan).toEqual(JSON.parse(readFileSync(path, 'utf8')));
    expect(plan.counts.families).toEqual({ ATTACH: 2, NOOP: 0, STAGED: 2, CONFLICT: 1, BLOCK: 1 });
    expect(plan.counts.members).toEqual({ CREATE: 5, NOOP: 1, STAGED: 4, CONFLICT: 1, BLOCK: 1 });
    expect(plan.counts.createInUnpackedFamilies).toBe(2);
    expect(attachPlanExitCode(plan)).toBe(2);
    expect(
      plan.families
        .filter((f) => f.chunk === null)
        .map((f) => f.class)
        .sort(),
    ).toEqual(['BLOCK', 'CONFLICT', 'STAGED', 'STAGED']);
    expect(plan.counts.codes).toEqual({
      'BLOCK:placement_anchor_not_allowed': 1,
      'CONFLICT:member_changed': 1,
      'STAGED:anchor_inactive': 1,
      'STAGED:family_not_bound': 2,
      'STAGED:label_indistinguishable': 1,
    });
    expect(plan.counts.mountDiffers).toEqual({ members: 3, create: 2 });
    expect(plan.chunks.map((c) => [c.wave, c.canary, c.created])).toEqual([
      ['seeded', false, 3],
      ['new', false, 2],
    ]);
    // the golden is a resume plan (one sibling is already attached), so it carves no canary
    expect(plan.canary.alreadyRun).toBe(true);
  });
});

describe('package entry', () => {
  const file = (name: string) => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8');
  it('is its own subpath export and tsup entry; the index never re-exports it (it embeds the seed data)', () => {
    expect(JSON.parse(file('package.json')).exports['./family-attach']).toMatchObject({
      import: './dist/family-attach.js',
      require: './dist/family-attach.cjs',
      types: './dist/family-attach.d.ts',
    });
    expect(file('tsup.config.ts')).toContain("'src/family-attach.ts'");
    expect(file('src/index.ts')).not.toMatch(/family-attach/);
  });
  it('is a pure module: no file system, network, process or environment access', () => {
    for (const name of ['family-attach.ts', 'family-attach-types.ts', 'family-attach-inputs.ts'])
      expect(file(`src/${name}`), name).not.toMatch(
        /from 'node:(fs|net|http|https|child_process|os|path)'|process\.env|fetch\(|\bfs\./,
      );
  });
});
