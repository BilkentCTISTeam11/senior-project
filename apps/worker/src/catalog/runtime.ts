/** Build-time constant only; normal source/tsc execution retains separate child entrypoints. */
declare const CATALOG_INSPECTOR_BUNDLE: boolean;
export const IS_INSPECTOR_BUNDLE =
  typeof CATALOG_INSPECTOR_BUNDLE !== 'undefined' && CATALOG_INSPECTOR_BUNDLE;
export const INSPECTION_CHILD_ARG = '--catalog-inspection-child';
