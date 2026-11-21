/**
 * CV3-05a5c (spec §4.3) — draws a `GlyphModel` as an inline front-elevation SVG filled with the front colour. No ids,
 * gradients, clip paths or `<use>` at all, so ~30 glyphs on a page cannot collide. Decorative: `aria-hidden`.
 */
import { GLYPH_H, type GlyphModel } from './kitchenCardGlyph';
import { isLightHex } from './KitchenSwatch';

const PAD = 3;

export function KitchenModuleGlyph({ model, colourHex, className }: { model: GlyphModel; colourHex?: string; className?: string }) {
  const light = isLightHex(colourHex);
  const ink = light ? 'rgba(0,0,0,0.6)' : 'rgba(255,255,255,0.9)';
  const fill = colourHex ?? '#d9d6cf';
  const { w, h } = model;
  const x0 = PAD;
  const y0 = PAD;
  const iw = w - PAD * 2;
  const ih = h - PAD * 2;
  const line = { stroke: ink, strokeWidth: 1.6, fill: 'none', strokeLinecap: 'round', strokeLinejoin: 'round' } as const;
  const fronts: React.ReactNode[] = [];
  const handles: React.ReactNode[] = [];
  if (model.body === 'doors') {
    // Drawers stack above the doors; a drawer-only module has drawers alone.
    const drawerH = model.drawers ? (model.doors ? Math.min(ih * 0.3, ih / (model.drawers + 1)) : ih / model.drawers) : 0;
    const drawersTotal = model.doors ? drawerH * model.drawers : ih;
    for (let k = 0; k < model.drawers; k++) {
      const y = y0 + (model.doors ? k * drawerH : (ih / model.drawers) * k);
      const hh = model.doors ? drawerH : ih / model.drawers;
      fronts.push(<rect key={`d${k}`} data-part="drawer" x={x0 + 2} y={y + 1} width={iw - 4} height={hh - 2} rx={1.5} {...line} />);
      handles.push(<path key={`dh${k}`} data-part="handle" d={`M${w / 2 - Math.min(8, iw / 4)} ${y + hh / 2}h${Math.min(16, iw / 2)}`} {...line} strokeWidth={2.4} />);
    }
    const top = y0 + (model.doors ? drawersTotal : 0);
    const doorH = model.doors ? ih - drawersTotal : 0;
    for (let k = 0; k < model.doors; k++) {
      const dw = iw / model.doors;
      const x = x0 + dw * k;
      fronts.push(<rect key={`o${k}`} data-part="door" x={x + 2} y={top + 2} width={dw - 4} height={doorH - 4} rx={1.5} {...line} />);
      // The handle sits on the inner edge of a pair, else on the free side.
      const hx = model.doors > 1 ? (k === 0 ? x + dw - 6 : x + 6) : x + dw - 7;
      handles.push(<path key={`oh${k}`} data-part="handle" d={`M${hx} ${top + doorH * 0.35}v${Math.min(18, doorH * 0.3)}`} {...line} strokeWidth={2.4} />);
    }
  } else if (model.body === 'open') {
    const rows = model.shelves + 1;
    for (let k = 1; k < rows; k++) fronts.push(<path key={`s${k}`} data-part="shelf" d={`M${x0 + 2} ${y0 + (ih / rows) * k}h${iw - 4}`} {...line} />);
  }
  const marks: React.ReactNode[] = [];
  if (model.marks.includes('sink')) marks.push(<rect key="sink" data-mark="sink" x={x0 + iw * 0.25} y={y0 - 1} width={iw * 0.5} height={6} rx={2} {...line} />);
  if (model.marks.includes('oven')) marks.push(<rect key="oven" data-mark="oven" x={x0 + iw * 0.2} y={y0 + ih * 0.12} width={iw * 0.6} height={ih * 0.22} rx={2} {...line} strokeDasharray="3 2" />);
  if (model.marks.includes('dishwasher')) marks.push(<path key="dw" data-mark="dishwasher" d={`M${x0 + iw * 0.2} ${y0 + 8}h${iw * 0.6}`} {...line} strokeDasharray="3 2" />);
  if (model.marks.includes('fridge')) marks.push(<path key="fr" data-mark="fridge" d={`M${x0 + 2} ${y0 + ih * 0.3}h${iw - 4}`} {...line} />);
  if (model.marks.includes('glass')) marks.push(<path key="gl" data-mark="glass" d={`M${x0 + iw * 0.2} ${y0 + ih * 0.8}l${iw * 0.2} -${ih * 0.25}`} {...line} opacity={0.7} />);
  if (model.marks.includes('corner')) marks.push(<path key="co" data-mark="corner" d={`M${x0 + 2} ${y0 + 2}L${x0 + iw - 2} ${y0 + ih - 2}`} {...line} opacity={0.5} />);
  if (model.marks.includes('blind')) marks.push(<path key="bl" data-mark="blind" d={`M${x0 + iw * 0.66} ${y0 + 2}v${ih - 4}`} {...line} opacity={0.5} />);
  return (
    <svg
      viewBox={`0 0 ${w} ${GLYPH_H}`}
      className={className}
      aria-hidden="true"
      focusable="false"
      data-glyph="module"
      data-body={model.body}
      data-doors={model.doors}
      data-drawers={model.drawers}
      data-shelves={model.shelves}
      data-aspect={model.aspect.toFixed(3)}
    >
      <rect data-part="body" x={x0} y={y0} width={iw} height={ih} rx={2} {...line} fill={fill} />
      {fronts}
      {handles}
      {marks}
    </svg>
  );
}
