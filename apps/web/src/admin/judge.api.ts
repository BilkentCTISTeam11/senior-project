import { useMutation } from '@tanstack/react-query';
import { api } from '../api/client';
import type { AdminAiReview } from './products.api';

/**
 * OC-09 W5b: `POST admin/assets/:id/judge` asks the AI judge for a new note on a version under review (at most 3 a day
 * per version; audited). It decides nothing. Its refusals: 503 CAPTURE_JUDGE_OFF, 409 JUDGE_NOT_ELIGIBLE
 * (`details.reason`), 409 JUDGEMENT_PENDING, 429 JUDGE_LIMIT.
 */
export const useRejudge = (onRequested?: () => void) =>
  useMutation({
    mutationFn: (assetId: string) => api<{ aiReview: AdminAiReview }>(`/admin/assets/${assetId}/judge`, { method: 'POST', body: {} }),
    onSuccess: () => onRequested?.(),
  });
