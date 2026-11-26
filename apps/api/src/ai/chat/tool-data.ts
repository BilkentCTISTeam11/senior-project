/** JSON remains inside an explicit data envelope even if a vendor embeds delimiter-looking text. */
export function untrustedData(data: unknown): string {
  return `<UNTRUSTED_DATA>\n${JSON.stringify(data).replace(/</g, '\\u003c').replace(/>/g, '\\u003e')}\n</UNTRUSTED_DATA>`;
}
