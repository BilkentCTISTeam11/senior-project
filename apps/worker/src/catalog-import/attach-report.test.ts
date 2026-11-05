import { describe, expect, it } from 'vitest';
import { planFamilyAttach } from '@keyif/catalog-manifest/family-attach';
import { synthAttach } from '../../../../packages/catalog-manifest/src/testing/attach-synthetic';
import { attachedObjects } from './attach-report.js';

describe('attachedObjects', () => {
  const synth = synthAttach([{ members: 3 }]);
  const plan = planFamilyAttach(synth.input);
  const family = plan.families[0]!;
  const member = family.members[0]!;
  const src = synth.input.members.find((m) => m.modelKey === member.modelKey)!;

  it('lists primary, mobile and every image under the keys the plan would upload', () => {
    const objects = attachedObjects(family, member, src, undefined);
    const planned = new Map(plan.uploadPlan.map((o) => [o.key, o]));
    expect(objects).toHaveLength(2 + src.images.length);
    for (const object of objects) expect(planned.get(object.key)).toEqual(object);
  });

  it('keeps the planned keys when the member is already attached (NOOP has no desired rows)', () => {
    const attached = { ...member, class: 'NOOP' as const, desired: null };
    expect(attachedObjects(family, attached, src, undefined)).toEqual(
      attachedObjects(family, member, src, undefined),
    );
  });

  it('takes the mobile file from the stage when the manifest has none, and refuses a member without one', () => {
    const pending = { ...src, mobile: null };
    const derived = { [member.modelKey]: { sha256: 'd'.repeat(64), bytes: 77 } };
    expect(attachedObjects(family, member, pending, derived)[1]).toMatchObject({
      sha256: 'd'.repeat(64),
      bytes: 77,
    });
    expect(() => attachedObjects(family, member, pending, undefined)).toThrow(
      'attach_member_source_missing',
    );
  });
});
