import { CAPTURE_REGISTRY } from '@keyif/scene-schema';
import { describe, expect, it } from 'vitest';
import en from '../../i18n/locales/en.json';
import tr from '../../i18n/locales/tr.json';
// Real CaptureResult exports of the owner's home (iPhone scan 2026-10-09, committed with consent as regression fixtures).
import groundFloor from '../../../../mobile/src/capture/__fixtures__/field/ground-floor-2026-10-09.json';
import openPlan from '../../../../mobile/src/capture/__fixtures__/field/open-plan-2026-10-09.json';
import { CAPTURE_EXACT, CAPTURE_PREFIXES, captureRoomOf, type ExampleRoom, guessRoomType, ITEM_SLUGS, ROOM_KEYWORDS } from './roomTypeGuess';

const byName = (roomName: string) => guessRoomType({ roomName });

describe('guessRoomType: names', () => {
  it.each([
    // tr
    ['Çocuk odası', 'KIDS'], ['Bebek odası', 'KIDS'], ['Oyun odası', 'KIDS'],
    ['Yatak Odası', 'BEDROOM'], ['Yatağım', 'BEDROOM'], ['Uyku köşesi', 'BEDROOM'],
    ['Salon', 'LIVING'], ['Oturma odası', 'LIVING'],
    ['Yemek odası', 'DINING'],
    ['Mutfak', 'KITCHEN'],
    ['Banyo', 'BATHROOM'], ['Tuvalet', 'BATHROOM'], ['WC', 'BATHROOM'],
    ['Çalışma odası', 'STUDY'], ['Ev Ofisi', 'STUDY'],
    // en
    ['Kids room', 'KIDS'], ['Nursery', 'KIDS'], ['Playroom', 'KIDS'],
    ['Master bedroom', 'BEDROOM'],
    ['Living room', 'LIVING'], ['Lounge', 'LIVING'],
    ['Dining room', 'DINING'],
    ['Kitchen', 'KITCHEN'],
    ['Bathroom', 'BATHROOM'], ['Guest wc', 'BATHROOM'],
    ['Office', 'STUDY'], ['Study', 'STUDY'],
    ['Master bed', 'BEDROOM'], ['Guest bath', 'BATHROOM'], ['BED', 'BEDROOM'], ['Kids bed', 'KIDS'],
    // upper-case Turkish, suffixes, seed template names (apps/api/assets/rooms/index.json)
    ['YATAK ODASI', 'BEDROOM'], ['ÇOCUK', 'KIDS'], ['Çocuk', 'KIDS'], ['ÇALIŞMA ODASI', 'STUDY'], ['KIDS ROOM', 'KIDS'],
    ['Küçük Yatak Odası', 'BEDROOM'], ['Geniş Yatak Odası', 'BEDROOM'], ['Yemek Odası', 'DINING'], ['Salonumuz', 'LIVING'],
  ] as const)('%s → %s', (name, room) => {
    expect(byName(name)).toBe(room);
  });

  it('covers every keyword', () => {
    for (const [room, keywords] of Object.entries(ROOM_KEYWORDS) as [ExampleRoom, readonly string[]][]) {
      for (const keyword of keywords) expect(byName(keyword), keyword).toBe(room);
    }
  });

  it('a kids bedroom is KIDS', () => {
    expect(byName('çocuk yatak odası')).toBe('KIDS');
    expect(byName('Kids bedroom')).toBe('KIDS');
  });

  it.each([
    ['Mutfak lavabosu', 'KITCHEN'],
    ['kidney', null], ['playstation', null], ['Swcx', null], ['bedding', null], ['bathe', null], ['abed', null], ['Stüdyo Daire', null], ['Oda 1', null], ['', null],
  ] as const)('word boundaries: %s → %s', (name, room) => {
    expect(byName(name)).toBe(room);
  });

  it('a tie in the room name falls through to the next level', () => {
    expect(byName('salon mutfak')).toBeNull();
    expect(guessRoomType({ roomName: 'salon mutfak', designName: 'Mutfak yenileme' })).toBe('KITCHEN');
    expect(guessRoomType({ roomName: 'salon mutfak', itemCategorySlugs: ['kanepe'] })).toBe('LIVING');
  });

  it('the room name wins over the design name, captures and products', () => {
    expect(guessRoomType({ roomName: 'Banyo', designName: 'Salon', capturedKeys: ['beds.bed'], itemCategorySlugs: ['kanepe'] })).toBe('BATHROOM');
    expect(guessRoomType({ roomName: 'Oda', designName: 'Yemek', capturedKeys: ['beds.bed'] })).toBe('DINING');
  });
});

describe('guessRoomType: captures and products', () => {
  it('maps capture keys (and legacy RoomPlan labels)', () => {
    expect(captureRoomOf('beds.bed')).toBe('BEDROOM');
    expect(captureRoomOf('beds.nightstand')).toBe('BEDROOM');
    expect(captureRoomOf('seating.sofa')).toBe('LIVING');
    expect(captureRoomOf('seating.sofa_bed')).toBe('LIVING');
    expect(captureRoomOf('seating.chair')).toBeNull();
    expect(captureRoomOf('appliances.hob')).toBe('KITCHEN');
    expect(captureRoomOf('appliances.washing_machine')).toBeNull();
    expect(captureRoomOf('kitchen.sink')).toBe('KITCHEN');
    expect(captureRoomOf('bathroom.toilet')).toBe('BATHROOM');
    expect(captureRoomOf('bed')).toBe('BEDROOM');
    expect(captureRoomOf('stove')).toBe('KITCHEN');
    expect(captureRoomOf('unknown')).toBeNull();
  });

  it('every capture prefix and exact key still exists in CAPTURE_REGISTRY', () => {
    const keys = CAPTURE_REGISTRY.map((def) => def.key);
    for (const [prefix] of CAPTURE_PREFIXES) expect(keys.some((key) => key.startsWith(prefix)), prefix).toBe(true);
    for (const key of ['beds.bed', 'seating.sofa', 'kitchen.sink', 'bathroom.toilet']) expect(keys, key).toContain(key);
    for (const key of Object.keys(CAPTURE_EXACT)) expect(keys, key).toContain(key);
  });

  it('decides a captured-only room from a real scan (owner field fixture, open plan with a kitchen)', () => {
    // Open plan: 4 sofas against 5 kitchen objects; ground floor: 2 sofas, 3 kitchen objects, 1 toilet.
    for (const [name, scan] of [['open plan', openPlan], ['ground floor', groundFloor]] as const) {
      expect(scan.objects.length).toBeGreaterThan(0);
      expect(guessRoomType({ capturedKeys: scan.objects.map((o) => o.category) }), name).toBe('KITCHEN');
    }
  });

  it('captured-only rooms: counts and ties', () => {
    expect(guessRoomType({ capturedKeys: ['beds.bed', 'beds.nightstand', 'seating.sofa'] })).toBe('BEDROOM');
    expect(guessRoomType({ capturedKeys: ['bathroom.toilet', 'bathroom.basin'] })).toBe('BATHROOM');
    expect(guessRoomType({ capturedKeys: ['beds.bed', 'seating.sofa'] })).toBeNull();
    expect(guessRoomType({ capturedKeys: ['beds.bed', 'seating.sofa'], itemCategorySlugs: ['yemek-masasi'] })).toBe('DINING');
  });

  it('items-only rooms', () => {
    expect(guessRoomType({ itemCategorySlugs: ['yatak', 'komodin', 'kanepe'] })).toBe('BEDROOM');
    expect(guessRoomType({ itemCategorySlugs: ['calisma-masasi', 'calisma-koltugu', undefined, null] })).toBe('STUDY');
    expect(guessRoomType({ itemCategorySlugs: ['sehpa', 'avize'] })).toBeNull();
    for (const [slug, room] of Object.entries(ITEM_SLUGS)) expect(guessRoomType({ itemCategorySlugs: [slug] }), slug).toBe(room);
  });

  it('an empty input is null', () => {
    expect(guessRoomType({})).toBeNull();
    expect(guessRoomType({ roomName: null, designName: '', capturedKeys: [], itemCategorySlugs: [] })).toBeNull();
  });
});

describe('editor.ai.examplesByRoom locale entries', () => {
  const rooms: ExampleRoom[] = ['LIVING', 'BEDROOM', 'KIDS', 'DINING', 'KITCHEN', 'BATHROOM', 'STUDY'];
  const sets = (locale: unknown) => (locale as { editor: { ai: { examples: string[]; examplesByRoom: Record<string, string[]> } } }).editor.ai;

  it('tr and en have the same rooms and three lines of at most 45 characters each', () => {
    for (const locale of [tr, en]) {
      const ai = sets(locale);
      expect(Object.keys(ai.examplesByRoom).sort()).toEqual([...rooms].sort());
      expect(ai.examples).toHaveLength(3);
      for (const room of rooms) {
        expect(ai.examplesByRoom[room], room).toHaveLength(3);
        for (const line of ai.examplesByRoom[room]!) expect(line.length, line).toBeLessThanOrEqual(45);
      }
    }
  });

  it('tr and en arrays have equal lengths', () => {
    expect(sets(en).examples.length).toBe(sets(tr).examples.length);
    for (const room of rooms) expect(sets(en).examplesByRoom[room]!.length, room).toBe(sets(tr).examplesByRoom[room]!.length);
  });
});
