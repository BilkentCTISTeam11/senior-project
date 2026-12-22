/**
 * OC-19 (owner 2026-12-14): the iPhone Object Capture scan is off for the live launch. Its two buttons on the vendor model
 * page ("Telefonla 3B tara" and the held scan's "Yeniden çekin", both only inside the app) show only in a web build with
 * `VITE_OBJECT_CAPTURE_SCAN=1` (the test stack may set it). Baked in at build time; off unless `1`.
 */
export function objectCaptureScanShown(flag: unknown = import.meta.env.VITE_OBJECT_CAPTURE_SCAN): boolean {
  return flag === '1';
}
