/**
 * CV2-19 C: the master switch for the built-in finishes. With `false` the editor offers the catalogue first: the floor and wall pickers
 * hide their Kütüphane tab (while the catalogue has products for that target) and a door that has a fitting catalogue product hides the
 * procedural shape and colour chips. A web build constant, no server change: the mobile app opens this same web build in its WebView
 * (`WEB_URL`, `editorUrl`), so it follows the same switch. A design that already uses a built-in key still renders it.
 */
export const SHOW_BUILTIN_FINISHES = false;

/** The surface targets whose built-in library tab may be hidden (the ceiling, structures and other pickers always keep it). */
export const HIDEABLE_LIBRARY_TARGETS: ReadonlySet<string> = new Set(['FLOOR', 'WALL']);

/**
 * Whether a SurfacePicker hides its Kütüphane tab: the master switch is off, the picker opted in (`hideLibrary`: the floor and wall
 * pickers only), and the catalogue query for the target answered with at least one product. Offline, an error, an unanswered query
 * or zero products show the library, so nobody is locked out.
 */
export function libraryTabHidden(input: {
  hideLibrary: boolean;
  target: string;
  catalogCount: number | null;
  catalogError: boolean;
  show?: boolean;
}): boolean {
  return (
    !(input.show ?? SHOW_BUILTIN_FINISHES) &&
    input.hideLibrary &&
    HIDEABLE_LIBRARY_TARGETS.has(input.target) &&
    !input.catalogError &&
    input.catalogCount !== null &&
    input.catalogCount >= 1
  );
}
