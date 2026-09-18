import { useQuery } from '@tanstack/react-query';
import { api } from '../api/client';

export interface CategoryNode {
  id: string;
  name: string;
  slug: string;
  depth: number;
  productCount: number;
  children: CategoryNode[];
}

export const categoryTreeKey = ['categories'] as const;

export const useCategoryTree = () =>
  useQuery({
    queryKey: categoryTreeKey,
    queryFn: () => api<CategoryNode[]>('/categories', { anonymous: true }),
    staleTime: 5 * 60_000,
  });
