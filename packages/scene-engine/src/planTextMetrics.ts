import { PLAN_FONT_CAP_HEIGHT, PLAN_FONT_UNITS_PER_EM, PLAN_FONT_WIDTH_RANGES } from './planTextMetrics.generated';

/**
 * Drawn width of a plan TEXT (PRO-V1-3 legend). The DXF's STANDARD style is arial.ttf with width factor 1; widths come from the
 * Arial-metric Liberation Sans table in `planTextMetrics.generated.ts`. The text height is read as the font's cap height, the widest of
 * the readings CAD programs use for a TrueType height, so a clipped cell stays inside its column in AutoCAD, LibreCAD and ezdxf alike.
 * Kerning is ignored (it only narrows). A character without a width in the table counts as a full em.
 */

/**
 * PRO-V1-4 R9: cap height / units per em of the plan font (1409 / 2048 ≈ 0.688). A plan text height is a cap height; renderers that size
 * text by the em (SVG `font-size`, a PDF font size) use `height / PLAN_FONT_CAP_RATIO`. One constant for the SVG and the PDF writer.
 */
export const PLAN_FONT_CAP_RATIO = PLAN_FONT_CAP_HEIGHT / PLAN_FONT_UNITS_PER_EM;

const widths = new Map<number, number>();
for (const [start, list] of PLAN_FONT_WIDTH_RANGES) list.forEach((w, i) => { if (w >= 0) widths.set(start + i, w); });

/** Width in the units of `height` (mm on the plan). */
export function planTextWidth(text: string, height: number): number {
  let units = 0;
  for (const ch of text) units += widths.get(ch.codePointAt(0)!) ?? PLAN_FONT_UNITS_PER_EM;
  return (units / PLAN_FONT_CAP_HEIGHT) * height;
}

/** `text` trimmed, or its longest prefix followed by `…` whose drawn width is at most `maxWidth`. */
export function clipPlanText(text: string, maxWidth: number, height: number): string {
  const s = text.trim();
  if (planTextWidth(s, height) <= maxWidth) return s;
  const chars = [...s];
  let width = planTextWidth('…', height);
  let n = 0;
  while (n < chars.length) {
    const next = width + planTextWidth(chars[n]!, height);
    if (next > maxWidth) break;
    width = next;
    n++;
  }
  return `${chars.slice(0, n).join('').trimEnd()}…`;
}
