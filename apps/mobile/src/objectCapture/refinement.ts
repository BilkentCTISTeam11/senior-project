/**
 * OC-11 slice 2b (plan rule 32 c; R8): the refinement state the API gives a refined child (`refinement`, codes only:
 * `apps/api/src/capture-ai/refine-projection.ts`). Absent or unreadable (any other version, an older server, the layer
 * off): null, and the status screen behaves as before the layer.
 */
export type ScanRefinement = { state: 'RUNNING' } | { state: 'REFINED'; by: 'AI' | 'CLEANUP' } | { state: 'RAW'; reason: string };

export function refinementOf(value: unknown): ScanRefinement | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const { state, by, reason } = value as { state?: unknown; by?: unknown; reason?: unknown };
  if (state === 'RUNNING') return { state };
  if (state === 'REFINED') return { state, by: by === 'AI' ? 'AI' : 'CLEANUP' };
  if (state === 'RAW') return { state, reason: typeof reason === 'string' ? reason : '' };
  return null;
}

/**
 * The line under the status for a refined or uploaded scan (R8, RQ3): REFINED by the AI -> `objectCapture.refine.done`;
 * RAW because the AI looked and found nothing to fix -> `.nothing`; RAW for any other end (a cap, no frames, a failed call,
 * the step cap with every step turned down, a worker failure) -> `.raw`. None for a clean-up-only refined model (no drafted
 * sentence says only that) or for a run an admin's decision ended (the admin's decision is the status).
 */
export function refinementNoteKey(refinement: ScanRefinement | null): string | null {
  if (refinement?.state === 'REFINED') return refinement.by === 'AI' ? 'objectCapture.refine.done' : null;
  if (refinement?.state !== 'RAW' || refinement.reason === 'ADMIN_DECIDED') return null;
  return refinement.reason === 'NOTHING_TO_FIX' ? 'objectCapture.refine.nothing' : 'objectCapture.refine.raw';
}
