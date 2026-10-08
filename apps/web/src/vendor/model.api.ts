import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, apiUpload } from '../api/client';

export type ModelRequestStatus = 'SUBMITTED' | 'IN_PROGRESS' | 'DELIVERED' | 'REJECTED';

export interface ModelRequest {
  id: string;
  status: ModelRequestStatus;
  note: string;
  photos: { key: string; url: string }[];
  adminNote: string | null;
  resolvedAt: string | null;
  createdAt: string;
  product: { id: string; name: string; slug: string };
}

export interface ModelRequestQuota {
  used: number;
  limit: number | null;
  remaining: number | null;
  periodStart: string;
}

export interface ModelRequestsResponse {
  items: ModelRequest[];
  quota: ModelRequestQuota;
}

export const MODEL_PHOTOS_MIN = 2;
export const MODEL_PHOTOS_MAX = 10;

const key = ['vendor', 'model-requests'] as const;

export const useModelRequests = () =>
  useQuery({ queryKey: key, queryFn: () => api<ModelRequestsResponse>('/vendor/model-requests') });

export function useCreateModelRequest() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({
      productId,
      note,
      photos,
    }: {
      productId: string;
      note: string;
      photos: File[];
    }) => {
      const form = new FormData();
      form.append('productId', productId);
      if (note.trim()) form.append('note', note.trim());
      photos.forEach((photo) => form.append('photos', photo));
      return apiUpload<ModelRequest>('/vendor/model-requests', form);
    },
    onSuccess: () => void client.invalidateQueries({ queryKey: key }),
  });
}
