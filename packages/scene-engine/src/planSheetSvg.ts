import type { PlanSheet, SheetItem } from './planSheet';
import { PLAN_FONT_CAP_RATIO } from './planTextMetrics';

/**
 * PRO-V1-4 D1: the SVG of a paper sheet, drawn from the same `PlanSheet` items in the same order as the web's PDF writer. Pure.
 *
 * Paper millimetres: `width="420mm" height="297mm" viewBox="0 0 420 297"`, so one user unit is one millimetre. Strokes are black with
 * butt caps and miter joins, the PDF defaults, so a line is exactly as long as its path (an 80 mm wall is 80 mm, not 80 + a cap).
 * Text is Liberation Sans (Arial-metric, the font the PDF embeds and the legend clipping measures), with `font-size` the em: the
 * item's cap height / PLAN_FONT_CAP_RATIO. Rotation turns about the anchor (radians, y down, written in degrees).
 *
 * The API accepts a presentation's plan only in the elements, attributes and value forms written here (`PLAN_SVG` in
 * apps/api/src/projects/presentation.snapshot.ts), so a new one goes into both.
 */

const fmt = (v: number): string => { const r = Math.round(v * 100) / 100; return String(r === 0 ? 0 : r); };
const ENTITY: Readonly<Record<string, string>> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' };
/** XML text: the five specials as entities; control characters, U+FFFE and U+FFFF out (XML 1.0 forbids most of them even escaped), tab and newline as spaces. */
const esc = (s: string): string => s.replace(/[\p{Cc}\uFFFE\uFFFF]/gu, (c) => (c === '\t' || c === '\n' || c === '\r' ? ' ' : '')).replace(/[&<>"']/g, (c) => ENTITY[c]!);

function item(it: SheetItem): string {
  if (it.kind === 'path') {
    const fill = it.fill ? `fill="${esc(it.fill)}"` : 'fill="none"';
    const stroke = it.stroke
      ? ` stroke="#000" stroke-width="${fmt(it.stroke.width)}" stroke-linecap="butt" stroke-linejoin="miter"${it.stroke.dash?.length ? ` stroke-dasharray="${it.stroke.dash.map(fmt).join(' ')}"` : ''}`
      : ' stroke="none"';
    return `<path d="${it.d}" ${fill}${stroke}/>`;
  }
  const [x, y] = [fmt(it.at[0]), fmt(it.at[1])];
  const rot = it.rotation ? ` transform="rotate(${fmt((it.rotation * 180) / Math.PI)} ${x} ${y})"` : '';
  return `<text x="${x}" y="${y}" font-family="Liberation Sans, Arial, sans-serif" font-size="${fmt(it.size / PLAN_FONT_CAP_RATIO)}" text-anchor="${it.anchor}" fill="#000"${rot}>${esc(it.text)}</text>`;
}

export function planSheetToSvg(sheet: PlanSheet): string {
  const [w, h] = [fmt(sheet.width), fmt(sheet.height)];
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}mm" height="${h}mm" viewBox="0 0 ${w} ${h}" xml:space="preserve">`,
    ...sheet.items.map(item),
    '</svg>',
    '',
  ].join('\n');
}
