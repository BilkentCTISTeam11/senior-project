import { CAPTURE_PHOTO_SLOTS } from '@keyif/scene-schema';
import { describe, expect, it } from 'vitest';
import { AssetTier, CaptureEvidencePurpose } from '../generated/prisma/client';
import { OBJECT_CAPTURE_PURPOSE_VERSION } from '../users/consent';
import { CAPTURE_EVIDENCE_PURPOSES, isPhotoModelAssetTier, parsePhotoSlots, PHOTO_MODEL_ASSET_TIER, startsWithFrames, storedPhotoSlots } from './evidence-purpose';
import { DUE_EVIDENCE, LIVE_EVIDENCE } from './evidence-sql';

const text = (fragment: { strings: readonly string[] }) => fragment.strings.join('?').replace(/\s+/g, ' ');

describe('OC-10a evidence purpose', () => {
  it('one list of purposes: the database enum, the consent versions and the API agree', () => {
    expect([...CAPTURE_EVIDENCE_PURPOSES]).toEqual(Object.values(CaptureEvidencePurpose));
    expect(Object.keys(OBJECT_CAPTURE_PURPOSE_VERSION)).toEqual([...CAPTURE_EVIDENCE_PURPOSES]);
  });

  it('review B1: a missing asset makes a row due, and not live, only for SCAN_FRAMES; the rest of both fragments is as before', () => {
    expect(text(DUE_EVIDENCE)).toBe(
      "( e.expires_at <= now() OR e.vendor_id IS NULL OR e.product_id IS NULL OR (e.asset_id IS NULL AND e.purpose = 'SCAN_FRAMES') "
      + 'OR p.deleted_at IS NOT NULL OR jsonb_array_length(e.frames) <> e.frame_count)');
    expect(text(LIVE_EVIDENCE)).toBe(
      '( e.purged_at IS NULL AND e.expires_at > now() AND e.vendor_id IS NOT NULL AND e.product_id IS NOT NULL '
      + "AND (e.asset_id IS NOT NULL OR e.purpose = 'PRODUCT_PHOTOS') AND p.id IS NOT NULL AND p.deleted_at IS NULL AND jsonb_array_length(e.frames) = e.frame_count)");
    // Neither takes a parameter: both are spliced into the sweep's claim and the readers as they are.
    expect(DUE_EVIDENCE.values).toEqual([]);
    expect(LIVE_EVIDENCE.values).toEqual([]);
  });

  it('part 10: the photo-model tier is the AssetTier value, and the only tier the photo-model rules key on', () => {
    expect(PHOTO_MODEL_ASSET_TIER).toBe(AssetTier.TIER3_PHOTO_MODEL);
    expect(Object.values(AssetTier)).toEqual(['TIER1_TEAM', 'TIER2_PARAMETRIC', 'TIER3_VENDOR_SCAN', 'TIER3_PHOTO_MODEL']);
    expect(isPhotoModelAssetTier(PHOTO_MODEL_ASSET_TIER)).toBe(true);
    for (const tier of [...Object.values(AssetTier).filter((value) => value !== PHOTO_MODEL_ASSET_TIER), null, undefined, '']) expect(isPhotoModelAssetTier(tier)).toBe(false);
  });

  it('the slots field names one slot of the shared list per photo, in order', () => {
    expect(parsePhotoSlots('FRONT,DIAGONAL_LEFT,SIDE', 3)).toEqual(['FRONT', 'DIAGONAL_LEFT', 'SIDE']);
    expect(parsePhotoSlots(' FRONT , CLOSEUP ', 2)).toEqual(['FRONT', 'CLOSEUP']);
    expect(parsePhotoSlots(CAPTURE_PHOTO_SLOTS.join(','), CAPTURE_PHOTO_SLOTS.length)).toEqual([...CAPTURE_PHOTO_SLOTS]);
    for (const [field, count] of [['FRONT,SIDE', 3], ['FRONT,SIDE,LEFT', 3], ['', 1], ['FRONT,', 1], [undefined, 1], [['FRONT'], 1], ['front', 1], ['constructor', 1]] as const) {
      expect(parsePhotoSlots(field, count)).toBeNull();
    }
  });

  it('OC-40: the values of older builds and sets, and the added ones, all read back', () => {
    const older = ['FRONT', 'DIAGONAL_LEFT', 'DIAGONAL_RIGHT', 'SIDE', 'BACK', 'CLOSEUP'], added = ['SIDE_LEFT', 'SIDE_RIGHT', 'BACK_DIAGONAL_LEFT', 'BACK_DIAGONAL_RIGHT', 'TOP', 'BOTTOM'];
    for (const slots of [older, added]) {
      expect(parsePhotoSlots(slots.join(','), slots.length)).toEqual(slots);
      expect(storedPhotoSlots(slots, slots.length)).toEqual(slots);
    }
  });

  it('a stored slot the list does not know reads as null; the list is as long as the frames', () => {
    expect(storedPhotoSlots(['FRONT', 'LEFT', 'SIDE'], 3)).toEqual(['FRONT', null, 'SIDE']);
    expect(storedPhotoSlots(['FRONT'], 2)).toEqual(['FRONT', null]);
    expect(storedPhotoSlots('FRONT', 1)).toEqual([null]);
    expect(storedPhotoSlots(['FRONT', 'SIDE'], 0)).toEqual([]);
  });

  it('review M7: a build may use a set only while it still starts with the frames the version was built from', () => {
    expect(startsWithFrames(['a', 'b', 'c'], ['a', 'b'])).toBe(true);
    expect(startsWithFrames(['a', 'b'], ['a', 'b'])).toBe(true);
    expect(startsWithFrames(['a', 'b'], [])).toBe(true);
    expect(startsWithFrames(['a', 'x', 'c'], ['a', 'b'])).toBe(false);
    expect(startsWithFrames(['b', 'a'], ['a', 'b'])).toBe(false);
    expect(startsWithFrames(['a'], ['a', 'b'])).toBe(false);
  });
});
