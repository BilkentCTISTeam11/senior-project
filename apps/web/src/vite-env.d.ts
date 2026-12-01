/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Host → surface map (src/surface/surface.ts). Unset: every host serves everything, as before the split. */
  readonly VITE_SURFACE_HOSTS?: string;
}
