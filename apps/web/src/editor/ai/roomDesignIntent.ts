import { z } from 'zod';
import { planCreditCost, type PlanCatalogue } from '@keyif/api-client';
import type { Me } from '../../auth/auth.api';
import { BAND_MAX, BRIEF_MAX, type ProposeForm } from './ai.api';

/**
 * RD-1: the chat's whole-room card. Its brief (up to the FULL_ROOM brief limit, not the 200-char note of the other cards) was built by
 * the server from the user's own messages; the budget is a closed integer. The editor answers it exactly as the "Odayı tasarla" form
 * does (FULL_ROOM, no pins, no move consent) and opens the review: nothing is applied automatically.
 */
export const roomDesignFields = {
  /** Informational only: FULL_ROOM runs on the scene the editor holds when the card is pressed, never on this version. */
  designVersion: z.number().int().min(0).optional(),
  brief: z.string().trim().min(1).max(BRIEF_MAX),
  style: z.string().min(1).max(40).optional(),
  budgetMaxTry: z.number().int().positive().max(BAND_MAX).optional(),
};
export type RoomDesignFields = z.infer<z.ZodObject<typeof roomDesignFields>>;

/** The AI form of a room design card: what "Odayı tasarla" submits. The budget stays the user's choice in the review (max null); it only appears as a line of the brief. */
export const roomDesignForm = (card: Pick<RoomDesignFields, 'brief'>): Partial<ProposeForm> => ({
  mode: 'FULL_ROOM', brief: card.brief, pins: [], moveConsent: false, min: null, max: null,
});

/** AiForm's gate: the user cannot pay the room design cost. Unknown cost or profile (not loaded) never blocks; the server still decides. */
export const roomDesignInsufficient = (me: Me | undefined, catalogue: PlanCatalogue | undefined): boolean => {
  if (!me || !catalogue) return false;
  const cost = planCreditCost(catalogue, 'room_design', 'auto');
  return cost !== null && (me.entitlements.credits?.total ?? 0) < cost;
};
