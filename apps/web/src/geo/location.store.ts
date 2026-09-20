import { create } from 'zustand';
import { persist } from 'zustand/middleware';

export type LocationSource = 'auto' | 'manual';

interface LocationState {
  city: string | null;
  district: string | null;
  source: LocationSource | null;
  /** True once we've tried the browser's geolocation at least once (don't re-prompt after a denial). */
  autoAttempted: boolean;
  setLocation: (city: string | null, district: string | null, source: LocationSource) => void;
  markAutoAttempted: () => void;
  clear: () => void;
}

export const useLocationStore = create<LocationState>()(
  persist(
    (set) => ({
      city: null,
      district: null,
      source: null,
      autoAttempted: false,
      setLocation: (city, district, source) => set({ city, district, source }),
      markAutoAttempted: () => set({ autoAttempted: true }),
      clear: () => set({ city: null, district: null, source: null }),
    }),
    { name: 'keyif.location' },
  ),
);
