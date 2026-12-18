import { emptyScene } from '@keyif/scene-schema';
import { expect, it } from 'vitest';
import { buildProposeBody, EMPTY_FORM, type ProposeForm } from './ai.api';
import { roomDesignForm, type RoomDesignFields } from './roomDesignIntent';

/**
 * RD S0 baseline, R17 / R18 / R19 (Renoda-AI/04-cases.csv) at the web seam where the chat card becomes the propose request.
 * Oracle: the request BODY that leaves the editor (`buildProposeBody`), not the card and not any success flag. The older assertions of
 * roomDesignIntent.test.ts (max stays null) are kept; this file records what that does to the outbound price band.
 */
const scene = emptyScene('00000000-0000-4000-8000-000000000001');
const cards: Record<string, RoomDesignFields> = {
  R17: { brief: 'Sadece yeni alacaklarım en fazla 90.000 TL olsun. Zemini koru.\nBütçe: en çok 90000 TL', budgetMaxTry: 90000 },
  R18: { brief: "Mevcutlar dahil salon toplamı 90.000 TL'yi geçmesin.\nBütçe: en çok 90000 TL", budgetMaxTry: 90000 },
  R19: { brief: "Japandi olsun, 90 bin TL'yi geçme.\nStil: japandi\nBütçe: en çok 90000 TL", style: 'japandi', budgetMaxTry: 90000 },
};
/** What AiForm holds after `roomAi.setForm(roomDesignForm(intent))` merges into the empty form. */
const bodyOf = (card: RoomDesignFields) => buildProposeBody({ requestKey: 'k', baseVersion: 3, scene, form: { ...EMPTY_FORM, ...roomDesignForm(card) } as ProposeForm });

it('control: the card brief carries the number and the user words, so the number reaches the server only as prose in `brief`', () => {
  for (const [id, card] of Object.entries(cards)) {
    const body = bodyOf(card);
    expect(body.mode, id).toBe('FULL_ROOM');
    expect(body.brief, id).toContain('90000 TL');
    expect(body.pinnedProductIds, id).toBeUndefined();
  }
  expect(bodyOf(cards.R17!).brief).toContain('Zemini koru');
});

it('baseline record: the outbound priceBand of all three budget cases is absent (measured: priceBand undefined for R17, R18 and R19)', () => {
  for (const [id, card] of Object.entries(cards)) expect('priceBand' in bodyOf(card), id).toBe(false);
});

// R17/R18/R19 reproduced gap (RD-1 form mapping): `roomDesignForm` sends max: null, so the numeric cap never reaches the pipeline.
it.fails('R17 gap: a card with budgetMaxTry 90000 sends priceBand.max 90000 (measured: no priceBand)', () => {
  expect(bodyOf(cards.R17!).priceBand?.max).toBe(90000);
});
it.fails('R19 gap: the cap is carried through the form for a style + cap request (measured: no priceBand)', () => {
  expect(bodyOf(cards.R19!).priceBand?.max).toBe(90000);
});
it('R18/R17 basis: the card has no field for the cap basis, so the two opposite requests produce the same structured body apart from prose', () => {
  const strip = (body: ReturnType<typeof bodyOf>) => { const { brief: _b, requestKey: _k, ...rest } = body; return rest; };
  expect(strip(bodyOf(cards.R17!))).toEqual(strip(bodyOf(cards.R18!)));
});
it.fails('R17 vs R18 gap: "new purchases only" and "whole room incl. existing" produce different structured requests', () => {
  const strip = (body: ReturnType<typeof bodyOf>) => { const { brief: _b, requestKey: _k, ...rest } = body; return rest; };
  expect(strip(bodyOf(cards.R17!))).not.toEqual(strip(bodyOf(cards.R18!)));
});
