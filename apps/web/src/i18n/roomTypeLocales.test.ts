import { describe, expect, it } from 'vitest';
import en from './locales/en.json';
import tr from './locales/tr.json';
import { CATEGORY_ROOM_TYPES } from '../admin/content.api';

/** P3-2m: the new RoomType values have labels in both locales; the category list offers ENTRANCE but never TERRACE/GARDEN (they map to OUTDOOR). */
const labels = (l: unknown) => (l as { roomType: Record<string, string> }).roomType;

describe('roomType labels', () => {
  it('names ENTRANCE, TERRACE and GARDEN in tr and en', () => {
    expect(['ENTRANCE', 'TERRACE', 'GARDEN'].map((k) => labels(tr)[k])).toEqual(['Giriş', 'Teras', 'Bahçe']);
    expect(['ENTRANCE', 'TERRACE', 'GARDEN'].map((k) => labels(en)[k])).toEqual(['Entrance', 'Terrace', 'Garden']);
  });
  it('has a label for every category room type', () => {
    for (const type of CATEGORY_ROOM_TYPES) {
      expect(labels(tr)[type], type).toBeTruthy();
      expect(labels(en)[type], type).toBeTruthy();
    }
  });
});

describe('category room types', () => {
  it('offers ENTRANCE (indoor) but not TERRACE/GARDEN (mapped to OUTDOOR before category filters)', () => {
    expect(CATEGORY_ROOM_TYPES).toContain('ENTRANCE');
    expect(CATEGORY_ROOM_TYPES).toContain('OUTDOOR');
    expect(CATEGORY_ROOM_TYPES).not.toContain('TERRACE');
    expect(CATEGORY_ROOM_TYPES).not.toContain('GARDEN');
  });
});
