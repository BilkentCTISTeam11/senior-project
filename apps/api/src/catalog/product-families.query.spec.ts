import { ConflictException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { assertFamilyMemberNotBundle, type ProductFamilyDb } from './product-families.query';

const db = (member: { productId: string } | null) => {
  const findUnique = vi.fn().mockResolvedValue(member);
  return { db: { productFamilyMember: { findUnique } } as unknown as ProductFamilyDb, findUnique };
};

describe('assertFamilyMemberNotBundle (CV2-05v-2c vendor PATCH preflight)', () => {
  it('refuses a member that would become a bundle with 409 FAMILY_MEMBER_NOT_BUNDLE', async () => {
    const { db: client, findUnique } = db({ productId: 'p1' });
    const error = await assertFamilyMemberNotBundle(client, 'p1', true).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConflictException);
    expect((error as ConflictException).getStatus()).toBe(409);
    expect((error as ConflictException).getResponse()).toMatchObject({ code: 'FAMILY_MEMBER_NOT_BUNDLE' });
    expect(findUnique).toHaveBeenCalledWith({ where: { productId: 'p1' }, select: { productId: true } });
  });

  it('lets a member stay a non-bundle and a non-member become a bundle (and does not query when no bundle is prospective)', async () => {
    const stays = db({ productId: 'p1' });
    await expect(assertFamilyMemberNotBundle(stays.db, 'p1', false)).resolves.toBeUndefined();
    expect(stays.findUnique).not.toHaveBeenCalled();
    const standalone = db(null);
    await expect(assertFamilyMemberNotBundle(standalone.db, 'p2', true)).resolves.toBeUndefined();
    expect(standalone.findUnique).toHaveBeenCalledOnce();
  });
});
