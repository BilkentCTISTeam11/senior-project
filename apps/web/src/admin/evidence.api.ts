import { useMutationState, useQuery } from '@tanstack/react-query';
import { api } from '../api/client';
import { ASSET_DECISION_KEY } from './products.api';

/**
 * OC-09 W7: the shoot photos of a scan, for the admin who reviews it (`admin-asset-evidence.controller.ts`).
 * Metadata is readable by every catalog admin role; the photos only by a role that may decide on a model, and only
 * after `POST …/view`, which writes that admin's first look to the audit log.
 */
export interface AdminEvidenceSet {
  id: string;
  purpose: 'SCAN_FRAMES' | (string & {});
  createdAt: string;
  /** When the set stops being readable: 30 days after the upload, or earlier (approval, withdrawal). */
  expiresAt: string;
  frameCount: number;
  consentVersion: number;
  /** Whether the AI judge may use this set. */
  aiUsable: boolean;
  viewedByMe: boolean;
  viewedAt: string | null;
}

export interface AdminAssetEvidence {
  /** OFF: photo storage is switched off or not ready; no frame can be read. */
  storage: 'ON' | 'OFF';
  canViewFrames: boolean;
  /** Live sets, newest first; today at most one. */
  sets: AdminEvidenceSet[];
}

export interface AdminEvidenceFrame {
  index: number;
  width: number;
  height: number;
  bytes: number;
}

export interface AdminEvidenceView {
  evidenceId: string;
  /** True when this call wrote the audit record (this admin's first look at the set). */
  firstView: boolean;
  viewedAt: string;
  expiresAt: string;
  frames: AdminEvidenceFrame[];
}

/** Under the catalog key: a decision on a model invalidates it, so the card sees at once that approval expired the set. */
export const assetEvidenceKey = (assetId: string) => ['admin', 'catalog', 'asset', assetId, 'evidence'] as const;

export const useAssetEvidence = (assetId: string) =>
  useQuery({ queryKey: assetEvidenceKey(assetId), queryFn: () => api<AdminAssetEvidence>(`/admin/assets/${assetId}/evidence`) });

/** "Show photos": records this admin's first look at the set (once) and returns the frame list. */
export const viewEvidence = (assetId: string, evidenceId: string) =>
  api<AdminEvidenceView>(`/admin/assets/${assetId}/evidence/${evidenceId}/view`, { method: 'POST', body: {} });

export const evidenceFramePath = (assetId: string, evidenceId: string, index: number) => `/admin/assets/${assetId}/evidence/${evidenceId}/frames/${index}`;

/** How many approve/reject calls have succeeded in this session; it grows the moment a decision lands. */
export function useAssetDecisionCount(): number {
  return useMutationState({ filters: { mutationKey: ASSET_DECISION_KEY, status: 'success' } }).length;
}
