import { useQuery } from '@tanstack/react-query';
import { api } from '../api/client';
import { type ProductCard } from './catalog.api';

export type HomeModuleType = 'HERO' | 'FEATURED_VENDORS' | 'EDITORS_PICK' | 'NEW_ARRIVALS' | 'BY_ROOM';
export type ModuleState = 'LIVE' | 'SCHEDULED' | 'EXPIRED' | 'DRAFT' | 'ARCHIVED';

/** What GET /home (and the admin preview) returns: the modules resolved to public content. */
export type HomeContent =
  | { kind: 'hero'; linkUrl: string | null; linkLabel: string | null }
  | { kind: 'vendors'; vendors: { id: string; slug: string; companyName: string; logoUrl: string | null; city: string | null }[] }
  | { kind: 'products'; products: ProductCard[] }
  | { kind: 'rooms'; rooms: { label: string; query: string }[] };

export interface ResolvedModule {
  id: string;
  type: HomeModuleType;
  title: string;
  subtitle: string | null;
  state: ModuleState;
  content: HomeContent;
}

/** Public Discover modules (decision ?D); an empty list leaves the page as it was. */
export const useHome = () => useQuery({ queryKey: ['home'], queryFn: () => api<ResolvedModule[]>('/home', { anonymous: true }), staleTime: 60_000 });
