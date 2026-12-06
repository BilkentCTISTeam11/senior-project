import type { SceneDocument } from '@keyif/scene-schema';

/** S4.5 Phase C (development only): the wire shapes of `/designs/:id/ai/layout-alternatives` (read from the API service, never invented client-side). */
export type AltPreset = 'free' | 'protect-seating' | 'scope-living';
export type AltProfile = 'fixture-symmetric' | 'fixture-asymmetric';
export const ALT_PRESETS: readonly AltPreset[] = ['free', 'protect-seating', 'scope-living'];
export const ALT_PROFILES: readonly AltProfile[] = ['fixture-symmetric', 'fixture-asymmetric'];
export const MAX_ALTERNATIVES = 3;

export type AltKind = 'objective_improvement' | 'preference_recommendation' | 'no_measured_gain';
export interface AltCheck { id: string; outcome: 'pass' | 'fail' | 'unmeasurable'; itemIds: string[] }
export interface AltVerification {
  verified: boolean; verificationHash: string; constraintsHash: string; baselineHash: string; mode: string; baseRevision: string;
  checks: AltCheck[]; failed: string[]; unmeasurable: string[]; preexistingIssues: number;
}
export interface AltDelta { dimension: string; ruleId: string; unit: string; baseline?: number; candidate?: number; evidence: string; direction: 'improved' | 'regressed' | 'unchanged' | 'unmeasured' }
export interface AltTradeOff { gains: string; costs: string; note?: { en: string; tr: string } }
export interface AltSuggestion {
  kind: AltKind; text: { en: string; tr: string }; lines: { en: string; tr: string }[];
  improvements: AltDelta[]; regressions: AltDelta[]; unmeasured: AltDelta[]; tradeOffs: AltTradeOff[]; missingEvidence: string[]; noGainReason?: string;
}
export interface AltCandidate {
  candidateId: string; sceneHash: string; scene: SceneDocument; verification: AltVerification; changedItemIds: string[];
  maxDisplacementM: number; maxRotationRad: number; suggestion: AltSuggestion; applicable: boolean;
}
export interface AltReference { label: 'current'; applicable: false; sceneHash: string; candidateId: string; verification: AltVerification }
export interface AltView {
  proposalId: string | null; designId: string; baseVersion: number; status: string; preset: string; profile: { id: string; revision: number; hash: string } | null;
  applyGate: 'open' | 'blocked'; applicable: boolean; reference: AltReference; alternatives: AltCandidate[]; pipelineStatus: string;
  rejected: unknown; diagnostics: unknown; knowledge: unknown; missingEvidence: string[]; timings: unknown; apiTimings: unknown; inline: boolean;
  acceptedCandidateId: string | null; acceptedVersion: number | null; undoneVersion: number | null;
}
export interface AltDesign { id: string; version: number; scene: SceneDocument }
export interface AltApproveResult { design: AltDesign; receipt: { proposalId: string; candidateId: string; savedVersion: number; sceneDigest: string } }
export interface AltUndoResult { design: AltDesign; receipt: { proposalId: string; undoneVersion: number; sceneDigest: string } }
