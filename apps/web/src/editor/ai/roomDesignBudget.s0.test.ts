import { emptyScene } from '@keyif/scene-schema';
import { describe, expect, it } from 'vitest';
import { buildProposeBody, EMPTY_FORM, type ProposeForm } from './ai.api';
import { roomDesignFields, roomDesignForm, type RoomDesignFields } from './roomDesignIntent';

/**
 * RD S0 baseline, R17 / R18 / R19 (Renoda-AI/04-cases.csv, Turkish and English prompts) at the web seam where the chat card becomes
 * the propose request. Oracle: the request BODY that leaves the editor (`buildProposeBody`), not the card and not any success flag.
 * Older assertions of roomDesignIntent.test.ts (max stays null) are kept; this file records what that does to the outbound price band.
 */
const scene = emptyScene('00000000-0000-4000-8000-000000000001');
const LANGS = ['tr', 'en'] as const;
type Lang = (typeof LANGS)[number];
/** 04-cases.csv, columns "tr" and "en", with the server's buildRoomBrief tail lines. */
const CARDS: Record<Lang, Record<'R17' | 'R18' | 'R19', RoomDesignFields>> = {
  tr: {
    R17: { brief: 'Sadece yeni alacaklarım en fazla 90.000 TL olsun. Zemini koru.\nBütçe: en çok 90000 TL', budgetMaxTry: 90000 },
    R18: { brief: "Mevcutlar dahil salon toplamı 90.000 TL'yi geçmesin.\nBütçe: en çok 90000 TL", budgetMaxTry: 90000 },
    R19: { brief: "Japandi olsun, 90 bin TL'yi geçme.\nStil: japandi\nBütçe: en çok 90000 TL", style: 'japandi', budgetMaxTry: 90000 },
  },
  en: {
    R17: { brief: 'Spend at most TRY 90,000 on new purchases only. Keep the floor.\nBütçe: en çok 90000 TL', budgetMaxTry: 90000 },
    R18: { brief: 'Keep the whole room including retained furniture below or equal to TRY 90,000.\nBütçe: en çok 90000 TL', budgetMaxTry: 90000 },
    R19: { brief: 'Make it Japandi, no more than TRY 90,000.\nStil: japandi\nBütçe: en çok 90000 TL', style: 'japandi', budgetMaxTry: 90000 },
  },
};
const FLOOR_PHRASE: Record<Lang, string> = { tr: 'Zemini koru', en: 'Keep the floor' };
const BASIS_KEY = /scope|basis|kapsam|interpret|includes?Existing|newOnly/i;

/** What AiForm holds after `roomAi.setForm(roomDesignForm(intent))` merges into the empty form. */
const bodyOf = (card: RoomDesignFields) => buildProposeBody({ requestKey: 'k', baseVersion: 3, scene, form: { ...EMPTY_FORM, ...roomDesignForm(card) } as ProposeForm });
const strip = (body: ReturnType<typeof bodyOf>) => { const { brief: _b, requestKey: _k, ...rest } = body; return rest; };

describe.each(LANGS)('R17 / R18 / R19 chat card to outbound propose body (%s)', (lang) => {
  const cards = CARDS[lang];

  it('control: the card brief carries the number and the user words, so the number reaches the server only as prose in `brief`', () => {
    for (const [id, card] of Object.entries(cards)) {
      const body = bodyOf(card);
      expect(body.mode, id).toBe('FULL_ROOM');
      expect(body.brief, id).toContain('90000 TL');
      expect(body.pinnedProductIds, id).toBeUndefined();
    }
    expect(bodyOf(cards.R17).brief).toContain(FLOOR_PHRASE[lang]);
  });

  it('baseline record: the outbound priceBand of all three budget cases is absent (measured: priceBand undefined for R17, R18 and R19)', () => {
    for (const [id, card] of Object.entries(cards)) expect('priceBand' in bodyOf(card), id).toBe(false);
  });

  // R17/R18/R19 reproduced gap (RD-1 form mapping): `roomDesignForm` sends max: null, so the numeric cap never reaches the pipeline.
  it.fails('R17 gap: a card with budgetMaxTry 90000 sends priceBand.max 90000 (measured: no priceBand)', () => {
    expect(bodyOf(cards.R17).priceBand?.max).toBe(90000);
  });
  it.fails('R19 gap: the cap is carried through the form for a style + cap request (measured: no priceBand)', () => {
    expect(bodyOf(cards.R19).priceBand?.max).toBe(90000);
  });
  it('R18/R17 basis record: the card has no typed cap-basis field, so the two opposite requests produce identical structured bodies apart from prose', () => {
    expect(strip(bodyOf(cards.R17))).toEqual(strip(bodyOf(cards.R18)));
  });
});

describe('R17 / R18 typed basis at the web card contract', () => {
  it('record: roomDesignFields exposes only designVersion, brief, style and budgetMaxTry', () => {
    expect(Object.keys(roomDesignFields).sort()).toEqual(['brief', 'budgetMaxTry', 'designVersion', 'style']);
  });
  // Once a typed basis field is added to `roomDesignFields`, convert this to a normal test asserting `roomDesignForm` + `buildProposeBody` forward distinct basis values.
  it.fails('R17 vs R18 gap: roomDesignFields includes a typed field for what the cap covers (measured: no basis property in roomDesignFields)', () => {
    expect(Object.keys(roomDesignFields).some((k) => BASIS_KEY.test(k))).toBe(true);
  });
});
