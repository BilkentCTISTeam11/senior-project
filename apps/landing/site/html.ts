// Minimal HTML building helpers for the build-time renderer. Every interpolated string goes through esc()/attr();
// `raw()` marks markup that was built by these helpers (never user input: the site has none).

const ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

export function esc(value: string | number): string {
  return String(value).replace(/[&<>"']/g, (c) => ESCAPES[c] ?? c);
}

/** ` name="value"` with the value escaped; nothing for `false`/`undefined`/`null`; a bare attribute for `true`. */
export function attr(name: string, value: string | number | boolean | undefined | null): string {
  if (value === false || value === undefined || value === null) return '';
  if (value === true) return ` ${name}`;
  return ` ${name}="${esc(value)}"`;
}

export function attrs(map: Record<string, string | number | boolean | undefined | null>): string {
  return Object.entries(map)
    .map(([k, v]) => attr(k, v))
    .join('');
}

/** JSON for a `<script type="application/json">` block: `<` is escaped so the data cannot close the element. */
export function jsonScript(value: unknown): string {
  return JSON.stringify(value).replace(/</g, '\\u003c');
}
