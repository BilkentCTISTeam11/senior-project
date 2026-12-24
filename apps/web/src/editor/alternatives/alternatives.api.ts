import { api, isApiError } from '../../api/client';
import { sceneCapabilityHeaders } from '../editor.api';
import type { SceneDocument } from '@keyif/scene-schema';
import type { AltApproveResult, AltCandidate, AltCreateBody, AltUndoResult, AltView } from './alternatives.types';

/**
 * S4.5 Phase C: development only. Off unless this is a dev build AND VITE_DESIGN_ALTERNATIVES_DEV=on. Read at call time (not module load) so a
 * test can stub the env per case. The server stays authoritative: with its own flag off every route here answers 404.
 */
export const alternativesEnabled = (): boolean => import.meta.env.DEV === true && import.meta.env.VITE_DESIGN_ALTERNATIVES_DEV === 'on';

const base = (designId: string) => `/designs/${designId}/ai/layout-alternatives`;
export const createAlternatives = (designId: string, body: AltCreateBody) => api<AltView>(base(designId), { method: 'POST', body });
export const readAlternatives = (designId: string, proposalId: string) => api<AltView>(`${base(designId)}/${proposalId}`);
export const approveAlternative = (designId: string, proposalId: string, candidateId: string) =>
  api<AltApproveResult>(`${base(designId)}/${proposalId}/approve`, { method: 'POST', body: { candidateId }, headers: sceneCapabilityHeaders() });
export const rejectAlternatives = (designId: string, proposalId: string) => api<{ proposalId: string; status: 'rejected' }>(`${base(designId)}/${proposalId}/reject`, { method: 'POST', body: {} });
export const undoAlternative = (designId: string, proposalId: string) => api<AltUndoResult>(`${base(designId)}/${proposalId}/undo`, { method: 'POST', body: {}, headers: sceneCapabilityHeaders() });

/** Every server code of these routes has an EN and TR text under `editor.alternatives.errors.<key>`; anything else is `UNKNOWN`. */
export const ALT_ERROR_CODES = [
  'ALT_STALE', 'ALT_TAMPERED', 'ALT_UNSAFE', 'ALT_UNDO_STALE', 'ALT_UNDO_BLOCKED', 'ALT_POOL_REQUIRED', 'ALT_NOT_OPEN', 'ALT_APPLY_BLOCKED',
  'ALT_NOT_ACCEPTED', 'ALT_NOTHING_TO_ARRANGE', 'ALT_GENERATION_FAILED', 'ALT_TOO_LARGE', 'ALT_CHAT_REQUEST_NOT_FOUND', 'ALT_CHAT_CONFIRMATION_MISMATCH',
  'VALIDATION_FAILED', 'NOT_FOUND', 'FLAG_OFF', 'RATE_LIMITED', 'NETWORK', 'DIRTY',
] as const;
export type AltErrorKey = (typeof ALT_ERROR_CODES)[number] | 'UNKNOWN';

export function altErrorKey(error: unknown): AltErrorKey {
  if (!isApiError(error)) return 'NETWORK';
  const code = error.code;
  if ((ALT_ERROR_CODES as readonly string[]).includes(code) && code !== 'FLAG_OFF' && code !== 'RATE_LIMITED' && code !== 'NETWORK' && code !== 'DIRTY') {
    // a design/proposal that is not found is NOT_FOUND; a bare 404 with no body code is the route itself being off
    return code as AltErrorKey;
  }
  if (error.statusCode === 429) return 'RATE_LIMITED';
  if (error.statusCode === 404) return 'FLAG_OFF';
  return 'UNKNOWN';
}

export const kindOf = (c: Pick<AltCandidate, 'suggestion'>) => c.suggestion.kind;

const sceneOf = (v: unknown) => v as SceneDocument;
export interface Move { itemId: string; productId: string; distanceM: number; rotated: boolean }
/** The meaningful differences against the CURRENT scene: items whose pose moved (centre distance in the floor plane, or a turn). */
export function movesOf(current: SceneDocument, candidate: SceneDocument): Move[] {
  const before = new Map(sceneOf(current).items.map((i) => [i.id, i]));
  const out: Move[] = [];
  for (const item of sceneOf(candidate).items) {
    const was = before.get(item.id);
    if (!was) continue;
    const distanceM = Math.hypot(item.position.x - was.position.x, item.position.z - was.position.z);
    const d = item.rotationY - was.rotationY;
    const rotated = Math.abs((((d + Math.PI) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI) - Math.PI) > 0.01;
    if (distanceM > 0.005 || rotated) out.push({ itemId: item.id, productId: item.productId, distanceM, rotated });
  }
  return out.sort((a, b) => b.distanceM - a.distanceM);
}
