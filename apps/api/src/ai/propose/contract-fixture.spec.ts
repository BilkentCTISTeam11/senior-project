import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildContractFixture, CONTRACT_FIXTURE_RELATIVE_PATH } from './__fixtures__/contract-fixture';
import { ProposalResponseSchema } from './propose.types';

const FIXTURE = resolve(__dirname, '../../../../..', CONTRACT_FIXTURE_RELATIVE_PATH);
/** `UPDATE_AI_CONTRACT_FIXTURE=1` rewrites the committed file; CI never sets it, so a drift fails instead of fixing itself. */
const UPDATE = process.env.UPDATE_AI_CONTRACT_FIXTURE === '1';
const serialise = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

describe('AI-06 contract fixture (web tests read it)', () => {
  it('equals what the real pipeline produces now', async () => {
    const built = await buildContractFixture();
    if (UPDATE) writeFileSync(FIXTURE, serialise(built));
    expect(existsSync(FIXTURE), `missing ${FIXTURE}; run with UPDATE_AI_CONTRACT_FIXTURE=1`).toBe(true);
    const committed = JSON.parse(readFileSync(FIXTURE, 'utf8')) as unknown;
    // Round-trip through JSON so `undefined` keys compare like the file does.
    expect(committed, 'the pipeline output changed: regenerate with UPDATE_AI_CONTRACT_FIXTURE=1 and update the web tests').toEqual(JSON.parse(JSON.stringify(built)));
    expect(readFileSync(FIXTURE, 'utf8')).toBe(serialise(built));
  });

  it('is a response the server schema accepts, with and without slots[].target', async () => {
    const built = await buildContractFixture();
    expect(ProposalResponseSchema.safeParse(built.response).success).toBe(true);
    expect(ProposalResponseSchema.safeParse(built.responseWithoutTarget).success).toBe(true);
    expect(ProposalResponseSchema.safeParse(built.responseWithoutBand).success).toBe(true);
    expect(built.responseWithoutBand.band).toBeNull();
    expect(built.response.slots.some((s) => s.target !== undefined)).toBe(true);
    expect(built.responseWithoutTarget.slots.every((s) => !('target' in s))).toBe(true);
  });

  it('covers every layer the review shows', async () => {
    const { response } = await buildContractFixture();
    const layers = new Set(response.slots.filter((s) => s.status !== 'UNPLACED').map((s) => s.layer));
    for (const layer of ['FLOOR', 'WALL', 'CEILING', 'WINDOW', 'DOOR', 'FURNITURE', 'LIGHTING']) expect([...layers], layer).toContain(layer);
    expect(response.scene.items.filter((i) => i.origin === 'AI').length).toBeGreaterThanOrEqual(4);
  });

  it('AI-07 E6f: carries one opening suggestion, joined by slotId to a NO_FIT slot without a cause, outside the scene', async () => {
    const { response } = await buildContractFixture();
    expect(response.openingResizes).toHaveLength(1);
    const resize = response.openingResizes![0]!;
    expect(response.unplaced.find((u) => u.slotId === resize.slotId)).toEqual({ slotId: resize.slotId, itemId: null, category: 'pencere', reason: 'NO_FIT', issueCodes: [] });
    expect(response.scene.openings.some((o) => o.openingId === resize.openingId && o.productId)).toBe(false);
    expect(resize.variantId).toBeNull();
  });
});

describe('AI-15 contract fixture carries designer notes', () => {
  it('has the three scripted notes, one per kind, inside the contract bounds, and their call in usage.stages', async () => {
    const { response } = await buildContractFixture();
    expect(response.notes?.map((n) => n.kind)).toEqual(['COLOR_LIGHT', 'LAYOUT', 'IDEA']);
    expect(response.notes!.every((n) => n.text.length > 0 && n.text.length <= 160)).toBe(true);
    expect(response.usage.stages.at(-1)).toMatchObject({ feature: 'notes', outcome: 'success' });
    const { notes: _notes, ...withoutNotes } = response;
    expect(ProposalResponseSchema.safeParse(withoutNotes).success).toBe(true);
    expect(ProposalResponseSchema.safeParse({ ...response, notes: [...response.notes!, ...response.notes!] }).success).toBe(false);
  });
});
