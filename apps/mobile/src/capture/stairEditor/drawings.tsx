import type { ReactNode } from 'react';
import { View } from 'react-native';
import Svg, { Circle, G, Line, Path, Polyline, Rect } from 'react-native-svg';

/**
 * P3-6g G2: the small in-house line drawings on the stair editor's picture cards (64×48, no assets). Port of apps/web/src/rooms/stairEditor/drawings.tsx
 * (react-native-svg); keep the two in step.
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
  Array.from({ length: n - 1 }, (_, i) => { const y = y0 + ((i + 1) * (y1 - y0)) / n; return <Line key={`v${x0}-${i}`} x1={x0} x2={x1} y1={y} y2={y} />; });
const treadsH = (x0: number, x1: number, y0: number, y1: number, n: number) =>
  Array.from({ length: n - 1 }, (_, i) => { const x = x0 + ((i + 1) * (x1 - x0)) / n; return <Line key={`h${y0}-${i}`} x1={x} x2={x} y1={y0} y2={y1} />; });

/** Side view: five steps climbing to the right, as a polyline. */
const SIDE_STEPS = <Polyline points="6,42 6,36 17,36 17,30 28,30 28,24 39,24 39,18 50,18 50,12 58,12" />;

const SHAPES: Record<DrawingId, ReactNode> = {
  STRAIGHT: (<><Rect x="22" y="5" width="20" height="38" />{treadsV(22, 42, 5, 43, 7)}<Path d="M32 38V12M28 16l4-4 4 4" /></>),
  L: (<><Rect x="10" y="22" width="16" height="22" />{treadsV(10, 26, 22, 44, 5)}<Rect x="10" y="6" width="16" height="16" /><Rect x="26" y="6" width="28" height="16" />{treadsH(26, 54, 6, 22, 6)}<Path d="M18 40V28M50 14H34M38 10l-4 4 4 4" /></>),
  U: (<><Rect x="10" y="14" width="18" height="30" />{treadsV(10, 28, 14, 44, 6)}<Rect x="36" y="14" width="18" height="30" />{treadsV(36, 54, 14, 44, 6)}<Rect x="10" y="5" width="44" height="9" /><Path d="M19 38V22M45 22v16M41 34l4 4 4-4" /></>),
  SPIRAL: (<><Circle cx="32" cy="24" r="19" /><Circle cx="32" cy="24" r="3" />{[0, 1, 2, 3, 4, 5, 6, 7].map((i) => { const a = (i * Math.PI) / 4; return <Line key={i} x1={32 + 3 * Math.cos(a)} y1={24 + 3 * Math.sin(a)} x2={32 + 19 * Math.cos(a)} y2={24 + 19 * Math.sin(a)} />; })}</>),
  HELICAL: (<><Circle cx="32" cy="24" r="19" /><Circle cx="32" cy="24" r="9" />{[0, 1, 2, 3, 4, 5, 6, 7].map((i) => { const a = (i * Math.PI) / 4; return <Line key={i} x1={32 + 9 * Math.cos(a)} y1={24 + 9 * Math.sin(a)} x2={32 + 19 * Math.cos(a)} y2={24 + 19 * Math.sin(a)} />; })}</>),
  CW: (<><Circle cx="32" cy="24" r="16" strokeDasharray="3 4" /><Path d="M32 8a16 16 0 0 1 16 16M43 20l5 4 4-5" /></>),
  CCW: (<><Circle cx="32" cy="24" r="16" strokeDasharray="3 4" /><Path d="M32 8a16 16 0 0 0-16 16M21 20l-5 4-4-5" /></>),
  LANDING: (<><Rect x="10" y="26" width="16" height="18" />{treadsV(10, 26, 26, 44, 4)}<Rect x="10" y="6" width="22" height="20" /><Rect x="32" y="6" width="22" height="20" />{treadsH(32, 54, 6, 26, 4)}<Path d="M18 38V30M24 16h24" /></>),
  WINDERS: (<><Rect x="10" y="26" width="16" height="18" />{treadsV(10, 26, 26, 44, 4)}<Path d="M10 6h44v20H10zM10 26L32 6M10 26L44 6M10 26L54 12M10 26l44 8" /></>),
  OPEN: (<><Rect x="8" y="6" width="18" height="36" />{treadsV(8, 26, 6, 42, 7)}<Rect x="38" y="6" width="18" height="36" />{treadsV(38, 56, 6, 42, 7)}</>),
  COLUMN: (<><Rect x="6" y="6" width="18" height="36" />{treadsV(6, 24, 6, 42, 7)}<Rect x="40" y="6" width="18" height="36" />{treadsV(40, 58, 6, 42, 7)}<Circle cx="32" cy="24" r="4" /></>),
  LOW_WALL: (<><Rect x="6" y="6" width="18" height="36" />{treadsV(6, 24, 6, 42, 7)}<Rect x="40" y="6" width="18" height="36" />{treadsV(40, 58, 6, 42, 7)}<Path d="M28 42V34h4v-8h4v-8h-4V10M36 18v-8" /></>),
  FULL: (<><Rect x="6" y="6" width="18" height="36" />{treadsV(6, 24, 6, 42, 7)}<Rect x="40" y="6" width="18" height="36" />{treadsV(40, 58, 6, 42, 7)}<Rect x="24" y="6" width="16" height="36" />{[10, 16, 22, 28, 34, 40].map((y) => <Line key={y} x1="24" y1={y + 2} x2="40" y2={y - 4} />)}</>),
  RAIL_NONE: (<>{SIDE_STEPS}<Path d="M6 42h52" strokeDasharray="2 4" /></>),
  BALUSTER: (<>{SIDE_STEPS}<Path d="M8 26L50 8" /><Path d="M12 36V24M23 30V20M34 24V15M45 18V10" /></>),
  GLASS: (<>{SIDE_STEPS}<Path d="M8 28l42-18v14L8 40z" /></>),
  BAR: (<>{SIDE_STEPS}<Path d="M8 30l42-18M8 36l42-18M8 24l42-18" /></>),
  NEWEL_NONE: (<>{SIDE_STEPS}</>),
  NEWEL_START: (<>{SIDE_STEPS}<Rect x="4" y="10" width="6" height="32" /></>),
  NEWEL_TURNS: (<>{SIDE_STEPS}<Rect x="26" y="4" width="6" height="26" /></>),
  NEWEL_START_TURNS: (<>{SIDE_STEPS}<Rect x="4" y="10" width="6" height="32" /><Rect x="34" y="2" width="6" height="22" /></>),
  FINIAL_BALL: (<><Rect x="26" y="20" width="12" height="24" /><Circle cx="32" cy="13" r="7" /></>),
  FINIAL_FLAT: (<><Rect x="26" y="20" width="12" height="24" /><Rect x="23" y="15" width="18" height="5" /></>),
};

/** A card drawing: decorative (the card's text is the accessible name), 64×48, drawn in `color`. */
export function Drawing({ id, color, width = 64, height = 48 }: { id: DrawingId; color: string; width?: number; height?: number }) {
  return (
    <View testID={`drawing-${id}`} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Svg viewBox="0 0 64 48" width={width} height={height}>
        <G fill="none" stroke={color} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">{SHAPES[id]}</G>
      </Svg>
    </View>
  );
}
