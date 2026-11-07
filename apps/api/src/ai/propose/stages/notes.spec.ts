import { describe, expect, it } from 'vitest';
import { MAX_OPTIONAL_PARAMS, MAX_UNION_PARAMS } from '../../provider-schema';
import { ProposalResponseSchema, UNPLACED_CODES, type ProposalCore } from '../propose.types';
import { livingRoom } from '../__fixtures__/world';
import { MAX_NOTES, notesMessage, notesParser, notesPrefix, notesProvider, UNPLACED_WORDS } from './notes';

const note = (kind: string, text: string) => ({ kind, text });

describe('AI-15 notes stage', () => {
  it('provider schema stays inside the measured Haiku limits: no optional property, no union, no bounds', () => {
    expect(notesProvider.optionalParams).toBe(0);
    expect(notesProvider.unionParams).toBe(0);
    expect(notesProvider.optionalParams).toBeLessThanOrEqual(MAX_OPTIONAL_PARAMS);
    expect(notesProvider.unionParams).toBeLessThanOrEqual(MAX_UNION_PARAMS);
    const text = JSON.stringify(notesProvider.schema);
    for (const word of ['maxItems', 'minItems', 'minimum', 'maximum', 'oneOf']) expect(text).not.toContain(word);
  });

  it('keeps valid notes in order and caps them at three (truncate, never reject)', () => {
    const out = notesParser('FULL_ROOM')({
      notes: [
        note('COLOR_LIGHT', 'Açık duvarlar odayı ferah gösterir.'), note('LAYOUT', 'Kapı önünde 90 cm geçiş bırakın.'),
        note('IDEA', 'Okuma köşesine bir lambader eklenebilir.'), note('COLOR_LIGHT', 'Sıcak beyaz ışık seçin.'),
      ],
    });
    expect(out).toHaveLength(MAX_NOTES);
    expect(out.map((n) => n.kind)).toEqual(['COLOR_LIGHT', 'LAYOUT', 'IDEA']);
  });

  it('cuts an over-long note at a word instead of failing the call', () => {
    const [only] = notesParser('FULL_ROOM')({ notes: [note('LAYOUT', 'Kanepenin arkasında ve yanlarında rahat bir geçiş bırakın '.repeat(5))] });
    expect(Array.from(only!.text).length).toBeLessThanOrEqual(160);
    expect(ProposalResponseSchema.shape.notes.safeParse([only]).success).toBe(true);
  });

  it('PICK_ONLY gets no LAYOUT note; a second IDEA, duplicates and unsafe notes are dropped', () => {
    const out = notesParser('PICK_ONLY')({
      notes: [
        note('LAYOUT', 'Kanepeyi pencereden uzak tutun.'), note('IDEA', 'Bir puf eklenebilir.'), note('IDEA', 'Bir ayna eklenebilir.'),
        note('COLOR_LIGHT', 'Bu halı 4.500 TL, daha ucuzunu alın.'), note('COLOR_LIGHT', 'Açık tonlar  iyi gider.'), note('COLOR_LIGHT', 'açık tonlar iyi gider.'),
      ],
    });
    expect(out).toEqual([{ kind: 'IDEA', text: 'Bir puf eklenebilir.' }, { kind: 'COLOR_LIGHT', text: 'Açık tonlar iyi gider.' }]);
  });

  it('an empty list is valid; a wrong shape or kind fails the call (the pipeline then ships without notes)', () => {
    expect(notesParser('FULL_ROOM')({ notes: [] })).toEqual([]);
    expect(() => notesParser('FULL_ROOM')({ notes: [note('BUDGET', 'x')] })).toThrow();
    expect(() => notesParser('FULL_ROOM')({ notes: [{ kind: 'IDEA' }] })).toThrow();
    expect(() => notesParser('FULL_ROOM')({ notes: [], extra: 1 })).toThrow();
  });

  it('the prefix bans orientation and daylight claims, products, prices and aliases, and gates LAYOUT for PICK_ONLY', () => {
    expect(notesPrefix).toMatch(/Never claim a compass direction, orientation, sun or amount of daylight/);
    expect(notesPrefix).toMatch(/Name categories, never products/);
    expect(notesPrefix).toMatch(/Never mention prices/);
    expect(notesPrefix).toMatch(/never for PICK_ONLY/);
    expect(notesPrefix).toMatch(/never state a measured distance/);
    expect(notesPrefix).toMatch(/never assume an item that is not there/);
    expect(notesPrefix).toMatch(/Never suggest anything in front of a window or a door/);
    expect(notesPrefix).toContain('UNTRUSTED_DATA_BEGIN');
  });

  it('AI-16 F5: unplaced reasons reach the prompt as plain words, never as enum codes', () => {
    for (const code of UNPLACED_CODES) expect(UNPLACED_WORDS[code]).toMatch(/^[a-z][a-z ]+$/);
    const core = {
      scene: { items: [], lighting: { preset: 'DAYLIGHT' } }, aiItemIds: [], slots: [],
      unplaced: [
        { slotId: 's1', itemId: null, category: 'perde', reason: 'ONE_CURTAIN_PER_WINDOW', issueCodes: [] },
        { slotId: 's2', itemId: null, category: 'kanepe', reason: 'NO_FIT', issueCodes: [] },
      ],
    } as unknown as ProposalCore;
    const message = notesMessage({
      mode: 'FULL_ROOM', locale: 'tr', room: livingRoom(), core, brief: null, dims: new Map(), finishColours: { floor: [], wall: [] }, catalogueCategories: [],
    });
    const trusted = (message[0]!.content[0] as { text: string }).text;
    expect(JSON.parse(trusted).unplaced).toEqual([
      { category: 'Perde', reason: 'one curtain per window' }, { category: 'Kanepe', reason: 'no room left for it' },
    ]);
    expect(JSON.stringify(JSON.parse(trusted).unplaced)).not.toMatch(/[A-Z]{2,}_/);
  });
});
