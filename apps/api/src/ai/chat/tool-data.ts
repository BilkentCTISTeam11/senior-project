/** JSON remains inside an explicit data envelope even if a vendor embeds delimiter-looking text. */
export function untrustedData(data: unknown): string {
  return `<UNTRUSTED_DATA>\n${JSON.stringify(data).replace(/</g, '\\u003c').replace(/>/g, '\\u003e')}\n</UNTRUSTED_DATA>`;
}
/** Metres as centimetres for the model and the cards, to the millimetre: 1.13 m is 113, not 112.99999999999999. */
export const dimsCmOf = (size: { width: number; depth: number; height: number }) => {
  const cm = (metres: number) => Math.round(metres * 1000) / 10;
  return { width: cm(size.width), depth: cm(size.depth), height: cm(size.height) };
};
