import type { ReactNode } from 'react';

/**
 * P3-6g G2: the small in-house line drawings on the stair editor's picture cards (64×48, `currentColor`, no assets).
 * Plan views for the stair type, turn and well; side views for the railing, newel posts and finials.
 */
export type DrawingId =
  | 'STRAIGHT' | 'L' | 'U' | 'SPIRAL' | 'HELICAL' | 'CW' | 'CCW'
  | 'LANDING' | 'WINDERS'
  | 'OPEN' | 'COLUMN' | 'LOW_WALL' | 'FULL'
  | 'RAIL_NONE' | 'BALUSTER' | 'GLASS' | 'BAR'
  | 'NEWEL_NONE' | 'NEWEL_START' | 'NEWEL_TURNS' | 'NEWEL_START_TURNS'
  | 'FINIAL_BALL' | 'FINIAL_FLAT';

/** Treads of a flight drawn as lines between two x (vertical flight) positions. */
const treadsV = (x0: number, x1: number, y0: number, y1: number, n: number) =>
  Array.from({ length: n - 1 }, (_, i) => { const y = y0 + ((i + 1) * (y1 - y0)) / n; return <line key={`v${x0}-${i}`} x1={x0} x2={x1} y1={y} y2={y} />; });
const treadsH = (x0: number, x1: number, y0: number, y1: number, n: number) =>
  Array.from({ length: n - 1 }, (_, i) => { const x = x0 + ((i + 1) * (x1 - x0)) / n; return <line key={`h${y0}-${i}`} x1={x} x2={x} y1={y0} y2={y1} />; });

/** Side view: five steps climbing to the right, as a polyline. */
const SIDE_STEPS = <polyline points="6,42 6,36 17,36 17,30 28,30 28,24 39,24 39,18 50,18 50,12 58,12" />;

const SHAPES: Record<DrawingId, ReactNode> = {
  STRAIGHT: (<><rect x="22" y="5" width="20" height="38" />{treadsV(22, 42, 5, 43, 7)}<path d="M32 38V12M28 16l4-4 4 4" /></>),
  L: (<><rect x="10" y="22" width="16" height="22" />{treadsV(10, 26, 22, 44, 5)}<rect x="10" y="6" width="16" height="16" /><rect x="26" y="6" width="28" height="16" />{treadsH(26, 54, 6, 22, 6)}<path d="M18 40V28M50 14H34M38 10l-4 4 4 4" /></>),
  U: (<><rect x="10" y="14" width="18" height="30" />{treadsV(10, 28, 14, 44, 6)}<rect x="36" y="14" width="18" height="30" />{treadsV(36, 54, 14, 44, 6)}<rect x="10" y="5" width="44" height="9" /><path d="M19 38V22M45 22v16M41 34l4 4 4-4" /></>),
  SPIRAL: (<><circle cx="32" cy="24" r="19" /><circle cx="32" cy="24" r="3" />{[0, 1, 2, 3, 4, 5, 6, 7].map((i) => { const a = (i * Math.PI) / 4; return <line key={i} x1={32 + 3 * Math.cos(a)} y1={24 + 3 * Math.sin(a)} x2={32 + 19 * Math.cos(a)} y2={24 + 19 * Math.sin(a)} />; })}</>),
  HELICAL: (<><circle cx="32" cy="24" r="19" /><circle cx="32" cy="24" r="9" />{[0, 1, 2, 3, 4, 5, 6, 7].map((i) => { const a = (i * Math.PI) / 4; return <line key={i} x1={32 + 9 * Math.cos(a)} y1={24 + 9 * Math.sin(a)} x2={32 + 19 * Math.cos(a)} y2={24 + 19 * Math.sin(a)} />; })}</>),
  CW: (<><circle cx="32" cy="24" r="16" strokeDasharray="3 4" /><path d="M32 8a16 16 0 0 1 16 16M43 20l5 4 4-5" /></>),
  CCW: (<><circle cx="32" cy="24" r="16" strokeDasharray="3 4" /><path d="M32 8a16 16 0 0 0-16 16M21 20l-5 4-4-5" /></>),
  LANDING: (<><rect x="10" y="26" width="16" height="18" />{treadsV(10, 26, 26, 44, 4)}<rect x="10" y="6" width="22" height="20" /><rect x="32" y="6" width="22" height="20" />{treadsH(32, 54, 6, 26, 4)}<path d="M18 38V30M24 16h24" /></>),
  WINDERS: (<><rect x="10" y="26" width="16" height="18" />{treadsV(10, 26, 26, 44, 4)}<path d="M10 6h44v20H10zM10 26L32 6M10 26L44 6M10 26L54 12M10 26l44 8" /></>),
  OPEN: (<><rect x="8" y="6" width="18" height="36" />{treadsV(8, 26, 6, 42, 7)}<rect x="38" y="6" width="18" height="36" />{treadsV(38, 56, 6, 42, 7)}</>),
  COLUMN: (<><rect x="6" y="6" width="18" height="36" />{treadsV(6, 24, 6, 42, 7)}<rect x="40" y="6" width="18" height="36" />{treadsV(40, 58, 6, 42, 7)}<circle cx="32" cy="24" r="4" /></>),
  LOW_WALL: (<><rect x="6" y="6" width="18" height="36" />{treadsV(6, 24, 6, 42, 7)}<rect x="40" y="6" width="18" height="36" />{treadsV(40, 58, 6, 42, 7)}<path d="M28 42V34h4v-8h4v-8h-4V10M36 18v-8" /></>),
  FULL: (<><rect x="6" y="6" width="18" height="36" />{treadsV(6, 24, 6, 42, 7)}<rect x="40" y="6" width="18" height="36" />{treadsV(40, 58, 6, 42, 7)}<rect x="24" y="6" width="16" height="36" />{[10, 16, 22, 28, 34, 40].map((y) => <line key={y} x1="24" y1={y + 2} x2="40" y2={y - 4} />)}</>),
  RAIL_NONE: (<>{SIDE_STEPS}<path d="M6 42h52" strokeDasharray="2 4" /></>),
  BALUSTER: (<>{SIDE_STEPS}<path d="M8 26L50 8" /><path d="M12 36V24M23 30V20M34 24V15M45 18V10" /></>),
  GLASS: (<>{SIDE_STEPS}<path d="M8 28l42-18v14L8 40z" /></>),
  BAR: (<>{SIDE_STEPS}<path d="M8 30l42-18M8 36l42-18M8 24l42-18" /></>),
  NEWEL_NONE: (<>{SIDE_STEPS}</>),
  NEWEL_START: (<>{SIDE_STEPS}<rect x="4" y="10" width="6" height="32" /></>),
  NEWEL_TURNS: (<>{SIDE_STEPS}<rect x="26" y="4" width="6" height="26" /></>),
  NEWEL_START_TURNS: (<>{SIDE_STEPS}<rect x="4" y="10" width="6" height="32" /><rect x="34" y="2" width="6" height="22" /></>),
  FINIAL_BALL: (<><rect x="26" y="20" width="12" height="24" /><circle cx="32" cy="13" r="7" /></>),
  FINIAL_FLAT: (<><rect x="26" y="20" width="12" height="24" /><rect x="23" y="15" width="18" height="5" /></>),
};

/** A card drawing: decorative (the card's text is the accessible name), 64×48, drawn in the text colour. */
export function Drawing({ id, className }: { id: DrawingId; className?: string }) {
  return (
    <svg viewBox="0 0 64 48" width="64" height="48" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false" data-drawing={id} className={className}>
      {SHAPES[id]}
    </svg>
  );
}
