import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, apiUpload } from '../api/client';
import { vendorMeKey } from './vendor.api';

// ───────────────────────── store profile (V18) ─────────────────────────

export type ContactOption = 'inquiry' | 'directions' | 'website';

export interface StoreProfile {
  companyName: string;
  slug: string;
  description: string | null;
  contactEmail: string | null;
  contactPhone: string | null;
  websiteUrl: string | null;
  logoUrl: string | null;
  coverUrl: string | null;
  prepTime: string | null;
  returnPeriod: string | null;
  deliveryRegions: string | null;
  returnTerms: string | null;
  contactPrefs: Record<ContactOption, boolean>;
  descriptionMax: number;
}

export type StoreProfileInput = Partial<
  Omit<StoreProfile, 'slug' | 'logoUrl' | 'coverUrl' | 'descriptionMax' | 'contactPrefs'>
> & { contactPrefs?: Partial<Record<ContactOption, boolean>> };

const profileKey = ['vendor', 'profile'] as const;

export const useStoreProfile = () =>
  useQuery({ queryKey: profileKey, queryFn: () => api<StoreProfile>('/vendor/profile') });

export function useUpdateStoreProfile() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: StoreProfileInput) =>
      api<StoreProfile>('/vendor/profile', { method: 'PATCH', body: input }),
    onSuccess: (profile) => {
      qc.setQueryData(profileKey, profile);
      void qc.invalidateQueries({ queryKey: vendorMeKey });
    },
  });
}

export function useUploadStoreImage() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ kind, file }: { kind: 'logo' | 'cover'; file: File }) => {
      const form = new FormData();
      form.append('file', file);
      return apiUpload<StoreProfile>(`/vendor/profile/images/${kind}`, form);
    },
    onSuccess: (profile) => qc.setQueryData(profileKey, profile),
  });
}

// ───────────────────────── store locations (V25) ─────────────────────────

export const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
export type Weekday = (typeof WEEKDAYS)[number];
export type OpeningHours = Partial<Record<Weekday, { open: string; close: string } | null>>;

export interface StoreLocation {
  id: string;
  name: string;
  address: string;
  city: string;
  district: string | null;
  latitude: number | null;
  longitude: number | null;
  openingHours: OpeningHours | null;
  appointmentOnly: boolean;
  pinDeviationM: number | null;
  verifiedAt: string | null;
}

export interface LocationInput {
  name: string;
  address: string;
  city: string;
  district?: string;
  latitude?: number;
  longitude?: number;
}

export type VerifyResult =
  | { status: 'VERIFIED' | 'MISMATCH'; deviationM: number; verifiedAt: string | null }
  | { status: 'UNAVAILABLE'; deviationM: null; verifiedAt: null };

const locationsKey = ['vendor', 'locations'] as const;

export const useStoreLocations = () =>
  useQuery({ queryKey: locationsKey, queryFn: () => api<StoreLocation[]>('/vendor/locations') });

function useLocationMutation<TVars, TResult = unknown>(fn: (vars: TVars) => Promise<TResult>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: locationsKey });
      void qc.invalidateQueries({ queryKey: vendorMeKey });
    },
  });
}

export const useSaveLocation = () =>
  useLocationMutation((vars: { id?: string; input: Partial<LocationInput> }) =>
    vars.id
      ? api<StoreLocation>(`/vendor/locations/${vars.id}`, { method: 'PATCH', body: vars.input })
      : api<StoreLocation>('/vendor/locations', { method: 'POST', body: vars.input }),
  );

export const useSetHours = () =>
  useLocationMutation(
    (vars: { id: string; openingHours: OpeningHours; appointmentOnly: boolean }) =>
      api<StoreLocation>(`/vendor/locations/${vars.id}/hours`, {
        method: 'PUT',
        body: { openingHours: vars.openingHours, appointmentOnly: vars.appointmentOnly },
      }),
  );

export const useVerifyLocation = () =>
  useLocationMutation((id: string) =>
    api<VerifyResult>(`/vendor/locations/${id}/verify`, { method: 'POST' }),
  );

export const useDeleteLocation = () =>
  useLocationMutation((id: string) => api(`/vendor/locations/${id}`, { method: 'DELETE' }));
