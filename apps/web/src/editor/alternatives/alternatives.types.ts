import type { SceneDocument } from '@keyif/scene-schema';
import { z } from 'zod';

/** S4.5 Phase C (development only): the wire shapes of `/designs/:id/ai/layout-alternatives` (read from the API service, never invented client-side). */
export type AltPreset = 'free' | 'protect-seating' | 'scope-living';
export type AltProfile = 'fixture-symmetric' | 'fixture-asymmetric';
export const ALT_PRESETS: readonly AltPreset[] = ['free', 'protect-seating', 'scope-living'];
export const ALT_PROFILES: readonly AltProfile[] = ['fixture-symmetric', 'fixture-asymmetric'];
export const MAX_ALTERNATIVES = 3;

export const layoutAlternativesRequestSchema = z.object({
  requestId: z.uuid(),
  designId: z.uuid(),
  baseVersion: z.number().int().nonnegative(),
  scope: z.literal('whole-room'),
  requestText: z.string().min(1).max(4000),
  protectedItemIds: z.array(z.string().min(1).max(128)).max(64),
  preferences: z.object({ balance: z.enum(['symmetric', 'asymmetric']) }).optional(),
});
export type LayoutAlternativesRequest = z.infer<typeof layoutAlternativesRequestSchema>;
export type AltCreateBody = { preset: AltPreset; profile?: AltProfile } | {
  chatRequestId: string; confirmedScope: LayoutAlternativesRequest['scope'];
  confirmedBalance?: NonNullable<LayoutAlternativesRequest['preferences']>['balance'];
};

export type AltKind = 'objective_improvement' | 'preference_recommendation' | 'no_measured_gain';
export interface AltCheck { id: string; outcome: 'pass' | 'fail' | 'unmeasurable' | 'contradictory'; itemIds: string[] }
export interface AltVerification {
  verified: boolean; verificationHash: string; constraintsHash: string; baselineHash: string; mode: string; baseRevision: string;
  checks: AltCheck[]; failed: string[]; unmeasurable: string[]; preexistingIssues: number; policy?: string;
}
/** S4.5 policy summary (server projection, bounded). `hard` decides applicability; `advisory` is disclosed, never a verdict of "satisfied". */
export type AltHardStatus = 'pass' | 'fail' | 'uncertain' | 'contradictory';
export interface AltAdvisoryEntry { id: string; kind: 'floor' | 'circulation'; ruleId: string; unit: string; baseline?: number; candidate?: number }
export interface AltAdvisory {
  status: 'pass' | 'fail' | 'unmeasured'; preexisting: AltAdvisoryEntry[]; resolved: AltAdvisoryEntry[]; introduced: AltAdvisoryEntry[]; worsened: AltAdvisoryEntry[];
  tradeOff: { resolved: string[]; introducedOrWorsened: string[] } | null; unmeasured: string[];
  counts: { preexisting: number; resolved: number; introduced: number; worsened: number }; truncated: boolean;
}
export interface AltRoute { verdict: 'pass' | 'fail' | 'uncertain'; widthM: number; door: string; item: string; bandM?: [number, number]; reason?: string; pinch?: { atX: number; atZ: number; clearanceM: number } }
export interface AltPolicy {
  hard: { status: AltHardStatus; failed: string[]; uncertain: string[]; contradictory: string[] };
  advisory: AltAdvisory; contradictions: { kind: string; itemId: string; regionId: string }[]; routes: AltRoute[]; routesTruncated: boolean; routesTotal: number; routesFailing: number; routesUncertain: number;
}
export interface AltDelta { dimension: string; ruleId: string; unit: string; baseline?: number; candidate?: number; evidence: string; direction: 'improved' | 'regressed' | 'unchanged' | 'unmeasured' }
export interface AltTradeOff { gains: string; costs: string; note?: { en: string; tr: string } }
export interface AltSuggestion {
  kind: AltKind; text: { en: string; tr: string }; lines: { en: string; tr: string }[];
  improvements: AltDelta[]; regressions: AltDelta[]; unmeasured: AltDelta[]; tradeOffs: AltTradeOff[]; missingEvidence: string[]; noGainReason?: string;
}
export type AltCandidate = {
  candidateId: string; sceneHash: string; scene: SceneDocument; verification: AltVerification; changedItemIds: string[];
  maxDisplacementM: number; maxRotationRad: number; suggestion: AltSuggestion; applicable: boolean;
} & AltPolicy
export type AltReference = { label: 'current'; applicable: false; sceneHash: string; candidateId: string; verification: AltVerification } & AltPolicy
export interface AltView {
  proposalId: string | null; designId: string; baseVersion: number; status: string; preset: string; profile: { id: string; revision: number; hash: string } | null;
  applyGate: 'open' | 'blocked'; applicable: boolean; reference: AltReference; alternatives: AltCandidate[]; pipelineStatus: string;
  rejected: unknown; diagnostics: unknown; knowledge: unknown; missingEvidence: string[]; timings: unknown; apiTimings: unknown; inline: boolean;
  acceptedCandidateId: string | null; acceptedVersion: number | null; undoneVersion: number | null;
}
export interface AltDesign { id: string; version: number; scene: SceneDocument }
export interface AltApproveResult { design: AltDesign; receipt: { proposalId: string; candidateId: string; savedVersion: number; sceneDigest: string } }
export interface AltUndoResult { design: AltDesign; receipt: { proposalId: string; undoneVersion: number; sceneDigest: string } }
