import { expect, it } from 'vitest';
import { z } from 'zod';
import { parsePlacement } from '../../assistant/DesignCards';
import { roomDesignFields, roomDesignForm, roomDesignInsufficient } from './roomDesignIntent';

const designId = '019a1122-1234-7123-8123-123456789abc';
const schema = z.object(roomDesignFields);
it('the budget is capped at the editor band limit (10,000,000)', () => {
  expect(schema.safeParse({ brief: 'salon', budgetMaxTry: 10_000_000 }).success).toBe(true);
  expect(schema.safeParse({ brief: 'salon', budgetMaxTry: 10_000_001 }).success).toBe(false);
});
it('the intent takes a brief up to 2000 characters (not the 200-char note) and rejects an empty or longer one', () => {
  expect(schema.safeParse({ brief: 'x'.repeat(2000) }).success).toBe(true);
  expect(schema.safeParse({ brief: 'x'.repeat(2001) }).success).toBe(false);
  expect(schema.safeParse({ brief: '   ' }).success).toBe(false);
  expect(schema.safeParse({ brief: 'salon', budgetMaxTry: -1 }).success).toBe(false);
  expect(schema.safeParse({ brief: 'salon', budgetMaxTry: 1.5 }).success).toBe(false);
  expect(schema.parse({ brief: 'salon', style: 'japandi', budgetMaxTry: 90000 })).toEqual({ brief: 'salon', style: 'japandi', budgetMaxTry: 90000 });
});
it('maps to the FULL_ROOM form: no pins, no move consent, no price range (the budget stays the user\'s choice in review)', () => {
  expect(roomDesignForm({ brief: 'salon' })).toEqual({ mode: 'FULL_ROOM', brief: 'salon', pins: [], moveConsent: false, min: null, max: null });
});
it('the chat card parser accepts a room_design card and rejects a malformed one', () => {
  const card = { designId, kind: 'room_design', designVersion: 3, brief: 'japandi salon', style: 'japandi', budgetMaxTry: 100000 };
  expect(parsePlacement(card)).toEqual(card);
  expect(parsePlacement({ ...card, brief: 'x'.repeat(2001) })).toBeUndefined();
  expect(parsePlacement({ ...card, designVersion: undefined })).toBeUndefined();
});
it('insufficient mirrors AiForm: credits below the room design cost; unknown cost or profile does not block', () => {
  const catalogue = { jobModes: { room_design: ['auto'] }, creditCosts: { room_design: { auto: 5 } } } as never;
  const me = (total: number) => ({ entitlements: { credits: { total } } }) as never;
  expect(roomDesignInsufficient(me(4), catalogue)).toBe(true);
  expect(roomDesignInsufficient(me(5), catalogue)).toBe(false);
  expect(roomDesignInsufficient(undefined, catalogue)).toBe(false);
  expect(roomDesignInsufficient(me(0), undefined)).toBe(false);
  expect(roomDesignInsufficient(me(0), { jobModes: {}, creditCosts: {} } as never)).toBe(false);
});
