import { describe, expect, it } from 'vitest';
import { MoodboardItemKind } from '../generated/prisma/client';
import { tileText } from './moodboard.rules';

const { PRODUCT, EXTERNAL, PHOTO, COLOR, NOTE } = MoodboardItemKind;

/** docs/tasks/pro/PRO-V1-24-moodboard.md section 4: what a tile's text may be. `undefined` is a refusal. */
describe('tileText', () => {
  it('cleans a caption and a colour name to one line; empty is none', () => {
    for (const kind of [PHOTO, COLOR]) {
      expect(tileText(kind, '  Açık \n meşe\u200B ')).toBe('Açık meşe');
      for (const empty of ['', ' \n ', '\u200B', null, undefined]) expect(tileText(kind, empty)).toBeNull();
    }
  });
  it('keeps the line breaks of a note, not the empty lines around it, and needs a text', () => {
    expect(tileText(NOTE, '\r\n Sıcak   ışık \r\n\r\nahşap\u00AD\n')).toBe('Sıcak ışık\n\nahşap');
    for (const empty of ['', ' \n ', null, undefined]) expect(tileText(NOTE, empty)).toBeUndefined();
  });
  it('counts characters as the database does, after the cleaning', () => {
    for (const [kind, max] of [[PHOTO, 120], [COLOR, 60], [NOTE, 500]] as const) {
      expect(tileText(kind, ` ${'😀'.repeat(max)} `)).toBe('😀'.repeat(max));
      expect(tileText(kind, 'x'.repeat(max + 1))).toBeUndefined();
    }
  });
  it('refuses control characters, and any text for a product', () => {
    for (const kind of [PHOTO, COLOR, NOTE]) expect(tileText(kind, 'a\u0000b')).toBeUndefined();
    for (const kind of [PRODUCT, EXTERNAL]) {
      expect(tileText(kind, 'x')).toBeUndefined();
      expect(tileText(kind, null)).toBeNull();
    }
  });
});
