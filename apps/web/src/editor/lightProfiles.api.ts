import { useQuery } from '@tanstack/react-query';
import { BUILT_IN_LIGHT_PROFILES, LIGHT_TYPE_ALLOWED_PROFILES } from '@keyif/scene-engine';
import { api } from '../api/client';

/** S7-02 (Işık-2): Wire shapes for `/light-profiles` and `product.lightSpec`. */

export interface ProductCustomIes {
  url: string;
  filename: string;
  sha256: string;
  sourceUrl: string;
  licenceTerms: string;
  uploadedAt: string;
}

export interface ProductLightSpec {
  lightType: string | null;
  profileId: string | null;
  lumens: number | null;
  cct: number | null;
  customIes: ProductCustomIes | null;
}

export interface LightProfileEntry {
  id: string;
  name: { tr: string; en: string };
  iesUrl: string | null;
  sha256?: string;
  symmetric: boolean;
  lumens: number;
  cct: number;
  licence: string;
  sourceUrl: string | null;
}

export interface LightProfilesCatalogue {
  version: number;
  licence: string;
  profiles: LightProfileEntry[];
  types: Record<string, string[]>;
}

export const FALLBACK_LIGHT_PROFILES_CATALOGUE: LightProfilesCatalogue = {
  version: 1,
  licence: 'CC0-1.0',
  profiles: BUILT_IN_LIGHT_PROFILES.map((p) => ({
    id: p.id,
    name: { tr: p.name.tr, en: p.name.en },
    iesUrl: null,
    symmetric: p.symmetric,
    lumens: p.lumens,
    cct: p.cct,
    licence: 'CC0-1.0',
    sourceUrl: null,
  })),
  types: Object.fromEntries(
    Object.entries(LIGHT_TYPE_ALLOWED_PROFILES).map(([k, v]) => [k, [...v]]),
  ),
};

export async function fetchLightProfiles(): Promise<LightProfilesCatalogue> {
  try {
    const res = await api<LightProfilesCatalogue>('/light-profiles');
    if (res && Array.isArray(res.profiles) && res.profiles.length > 0) return res;
  } catch {
    // Graceful fallback to bundled static catalogue when offline or in mocked tests.
  }
  return FALLBACK_LIGHT_PROFILES_CATALOGUE;
}

export function useLightProfiles() {
  return useQuery({
    queryKey: ['light-profiles'],
    queryFn: fetchLightProfiles,
    staleTime: 5 * 60_000,
    placeholderData: FALLBACK_LIGHT_PROFILES_CATALOGUE,
  });
}
