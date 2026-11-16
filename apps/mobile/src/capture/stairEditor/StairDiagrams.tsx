import type { ReactNode } from 'react';
import { Text, View, useWindowDimensions } from 'react-native';
import Svg, { Circle, Ellipse, G, Line, Path, Polygon, Polyline, Rect, Text as SvgText } from 'react-native-svg';
import { useTranslation } from 'react-i18next';
import { colors } from '../../theme';
import { MAX_FONT_SCALE } from '../../ui/fontScale';

/**
 * P3-6h h2.9: explanatory stair pictures for people who do not know the stair terms. react-native-svg, no assets.
 * `RailingAnatomy` names every railing part on a plan plus a side view; `RailingOptionPicture` and `WellOptionPicture`
 * are the small pictures on the option cards. Drawn in the editor's own style (grey treads, dark ink rails in
 * `currentColor`, one accent). Port of apps/web/src/rooms/stairEditor/StairDiagrams.tsx: keep the two in step.
 */
export type RailingAnatomyType = 'STRAIGHT' | 'L' | 'U';
export type RailingOptionKind = 'NONE' | 'BALUSTER' | 'GLASS' | 'BAR' | 'WALL' | 'TURNED';
export type WellOptionMode = 'OPEN' | 'COLUMN' | 'LOW_WALL' | 'FULL';
export type RailingPartId = 'inner' | 'outer' | 'left' | 'right' | 'wall' | 'handrail' | 'baluster' | 'newel' | 'guard' | 'well';

/** The numbered legend, in order. STRAIGHT swaps inner/outer for left/right and has no well. Same on both platforms. */
export function railingParts(type: RailingAnatomyType): RailingPartId[] {
  return type === 'STRAIGHT'
    ? ['left', 'right', 'wall', 'handrail', 'baluster', 'newel', 'guard']
    : ['inner', 'outer', 'wall', 'handrail', 'baluster', 'newel', 'guard', 'well'];
}

const GREY = '#d9d2c8'; // ink-200: treads and slabs
const GREY_LINE = '#b8afa4'; // ink-300: tread lines, ghost lines
const WALL = '#ece7df'; // ink-100: wall behind
const ACCENT = '#47664a'; // emerald-600: the highlighted part and the numbered markers
const ACCENT_SOFT = '#e2ebe1'; // emerald-100

const INK_W = 3; // railing line weight in the 340 x 200 drawing
const THIN = 1.2;

/** Treads of a flight drawn as lines across it (vertical flight). */
const treadsV = (x0: number, x1: number, y0: number, y1: number, n: number) =>
  Array.from({ length: n - 1 }, (_, i) => { const y = y0 + ((i + 1) * (y1 - y0)) / n; return <Line key={`tv${i}`} x1={x0} x2={x1} y1={y} y2={y} stroke={GREY_LINE} strokeWidth={THIN} />; });
const treadsH = (x0: number, x1: number, y0: number, y1: number, n: number) =>
  Array.from({ length: n - 1 }, (_, i) => { const x = x0 + ((i + 1) * (x1 - x0)) / n; return <Line key={`th${i}`} x1={x} x2={x} y1={y0} y2={y1} stroke={GREY_LINE} strokeWidth={THIN} />; });

/** A numbered marker with a leader line from the part (px, py) to the badge (bx, by). */
function Marker({ n, from, at }: { n: number; from: [number, number]; at: [number, number] }) {
  return (
    <G>
      <Line x1={from[0]} y1={from[1]} x2={at[0]} y2={at[1]} stroke={ACCENT} strokeWidth={1.2} />
      <Circle cx={from[0]} cy={from[1]} r={2} fill={ACCENT} />
      <Circle cx={at[0]} cy={at[1]} r={8.5} fill={ACCENT} />
      <SvgText x={at[0]} y={at[1] + 4} textAnchor="middle" fontSize={11.5} fontWeight="700" fill="#ffffff">{n}</SvgText>
    </G>
  );
}

const rail = (pts: string) => <Polyline points={pts} fill="none" stroke="currentColor" strokeWidth={INK_W} strokeLinecap="round" strokeLinejoin="round" />;
const newel = (x: number, y: number) => <Rect key={`n${x}-${y}`} x={x - 4.5} y={y - 4.5} width={9} height={9} fill="currentColor" />;

/** Plan view of a U stair: flights A and B with the well between them, a wall on the left. */
function planU(idx: (p: RailingPartId) => number): ReactNode {
  return (
    <>
      <Rect x={18} y={28} width={6} height={146} fill={WALL} stroke={GREY_LINE} strokeWidth={THIN} />
      <Rect x={70} y={58} width={36} height={114} fill={ACCENT_SOFT} stroke={ACCENT} strokeWidth={1.6} strokeDasharray="4 3" />
      <Rect x={32} y={58} width={38} height={114} fill={GREY} stroke={GREY_LINE} strokeWidth={THIN} />{treadsV(32, 70, 58, 172, 8)}
      <Rect x={106} y={58} width={38} height={114} fill={GREY} stroke={GREY_LINE} strokeWidth={THIN} />{treadsV(106, 144, 58, 172, 8)}
      <Rect x={32} y={30} width={112} height={28} fill={GREY} stroke={GREY_LINE} strokeWidth={THIN} />
      <Path d="M51 160V74M46 82l5-8 5 8" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" />
      <Path d="M125 74v86M120 152l5 8 5-8" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" />
      <Line x1={28} y1={58} x2={28} y2={172} stroke="currentColor" strokeWidth={2} strokeLinecap="round" />
      {rail('70,172 70,58')}{rail('106,172 106,58')}{rail('144,172 144,30')}
      {newel(70, 172)}{newel(106, 172)}{newel(144, 172)}{newel(144, 58)}
      <Marker n={idx('inner')} from={[70, 84]} at={[88, 84]} />
      <Marker n={idx('inner')} from={[106, 84]} at={[88, 84]} />
      <Marker n={idx('outer')} from={[144, 110]} at={[160, 110]} />
      <Marker n={idx('wall')} from={[28, 150]} at={[28, 188]} />
      <Marker n={idx('newel')} from={[144, 172]} at={[162, 156]} />
      <Marker n={idx('well')} from={[88, 150]} at={[88, 188]} />
    </>
  );
}

/** Plan view of an L stair: one flight, a landing, a second flight; the open corner inside the turn is the well. */
function planL(idx: (p: RailingPartId) => number): ReactNode {
  return (
    <>
      <Rect x={18} y={40} width={6} height={134} fill={WALL} stroke={GREY_LINE} strokeWidth={THIN} />
      <Rect x={72} y={80} width={74} height={92} fill={ACCENT_SOFT} stroke={ACCENT} strokeWidth={1.6} strokeDasharray="4 3" />
      <Rect x={32} y={80} width={40} height={92} fill={GREY} stroke={GREY_LINE} strokeWidth={THIN} />{treadsV(32, 72, 80, 172, 7)}
      <Rect x={72} y={40} width={74} height={40} fill={GREY} stroke={GREY_LINE} strokeWidth={THIN} />{treadsH(72, 146, 40, 80, 7)}
      <Rect x={32} y={40} width={40} height={40} fill={GREY} stroke={GREY_LINE} strokeWidth={THIN} />
      <Path d="M52 162V96M47 104l5-8 5 8" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" />
      <Path d="M84 60h52M128 55l8 5-8 5" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" />
      <Line x1={28} y1={40} x2={28} y2={172} stroke="currentColor" strokeWidth={2} strokeLinecap="round" />
      {rail('72,172 72,80 146,80')}{rail('32,40 146,40')}
      {newel(72, 172)}{newel(32, 40)}{newel(146, 80)}
      <Marker n={idx('inner')} from={[72, 124]} at={[92, 124]} />
      <Marker n={idx('inner')} from={[110, 80]} at={[110, 100]} />
      <Marker n={idx('outer')} from={[110, 40]} at={[110, 22]} />
      <Marker n={idx('wall')} from={[28, 150]} at={[28, 188]} />
      <Marker n={idx('newel')} from={[72, 172]} at={[92, 186]} />
      <Marker n={idx('well')} from={[126, 140]} at={[126, 188]} />
    </>
  );
}

/** Plan view of a straight stair: one flight with a left and a right railing. */
function planStraight(idx: (p: RailingPartId) => number): ReactNode {
  return (
    <>
      <Rect x={70} y={30} width={44} height={142} fill={GREY} stroke={GREY_LINE} strokeWidth={THIN} />{treadsV(70, 114, 30, 172, 9)}
      <Path d="M92 160V46M86 54l6-8 6 8" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" />
      {rail('70,172 70,30')}{rail('114,172 114,30')}
      {newel(70, 172)}{newel(114, 172)}
      <Marker n={idx('left')} from={[70, 100]} at={[44, 100]} />
      <Marker n={idx('right')} from={[114, 100]} at={[140, 100]} />
      <Marker n={idx('newel')} from={[114, 172]} at={[140, 160]} />
    </>
  );
}

const EX = 192; // side view: first nosing x
const rise = (i: number) => 156 - 16 * i; // tread top of step i
const pitchY = (x: number, offset: number) => 156 - 0.8 * (x - EX) - offset; // line parallel to the nosings, `offset` above them

/** Side view of the flight: steps, wall behind with its handrail, balusters under the top rail, the newel at the start and the guard at the top. */
function side(idx: (p: RailingPartId) => number): ReactNode {
  const balusters = [0, 1, 2, 3, 4].map((i) => { const x = EX + 6 + 20 * i; return <Line key={`b${i}`} x1={x} x2={x} y1={rise(i)} y2={pitchY(x, 42)} stroke="currentColor" strokeWidth={1.5} />; });
  const brackets = [0, 2, 4].map((i) => { const x = EX + 10 + 20 * i; return <Line key={`k${i}`} x1={x} x2={x} y1={pitchY(x, 24)} y2={pitchY(x, 24) + 8} stroke="currentColor" strokeWidth={1.5} />; });
  const guardPosts = [318, 328, 338].map((x) => <Line key={`g${x}`} x1={x} x2={x} y1={76} y2={34} stroke="currentColor" strokeWidth={1.5} />);
  return (
    <>
      <Polygon points={`${EX},172 292,172 292,26 ${EX},26`} fill={WALL} stroke={GREY_LINE} strokeWidth={THIN} />
      <Path d="M192 172V156H212V140H232V124H252V108H272V92H292V76H312V172Z" fill={GREY} stroke={GREY_LINE} strokeWidth={THIN} strokeLinejoin="round" />
      <Rect x={312} y={76} width={28} height={8} fill={GREY} stroke={GREY_LINE} strokeWidth={THIN} />
      <Line x1={EX} y1={pitchY(EX, 24)} x2={292} y2={pitchY(292, 24)} stroke="currentColor" strokeWidth={2} strokeLinecap="round" />{brackets}
      {balusters}
      {rail(`${EX},${pitchY(EX, 42)} 292,${pitchY(292, 42)} 340,${pitchY(292, 42)}`)}
      {guardPosts}
      <Rect x={184} y={108} width={10} height={64} fill="currentColor" /><Circle cx={189} cy={103} r={5} fill="currentColor" />
      <Marker n={idx('handrail')} from={[214, pitchY(214, 42)]} at={[214, 62]} />
      <Marker n={idx('baluster')} from={[EX + 66, 92]} at={[EX + 76, 52]} />
      <Marker n={idx('wall')} from={[238, pitchY(238, 24)]} at={[246, 160]} />
      <Marker n={idx('newel')} from={[189, 140]} at={[176, 186]} />
      <Marker n={idx('guard')} from={[326, 34]} at={[326, 12]} />
    </>
  );
}

/**
 * Labelled diagram of the railing parts: a plan (left) and a side view (right) with numbered markers, and the numbered
 * legend underneath as real text. U and L name the inner and outer railing and the well; STRAIGHT says left and right.
 * The whole block is one accessible image whose label lists the parts.
 */
export function RailingAnatomy({ type, color = colors.ink[950], width }: { type: RailingAnatomyType; color?: string; width?: number }) {
  const { t } = useTranslation();
  const win = useWindowDimensions();
  const w = Math.min(width ?? win.width - 32, 480);
  const parts = railingParts(type);
  const label = (p: RailingPartId) => t(`homes.stairs.diagram.part.${p}`);
  const idx = (p: RailingPartId) => parts.indexOf(p) + 1;
  const alt = t('homes.stairs.diagram.anatomyAlt', { parts: parts.map(label).join(', ') });
  return (
    <View testID="railing-anatomy" accessible accessibilityRole="image" accessibilityLabel={alt} style={{ width: w }}>
      <View importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
        <Svg viewBox="0 0 340 200" width={w} height={(w * 200) / 340} color={color} fill="none">
          <SvgText x={14} y={14} fontSize={11.5} fontWeight="600" fill={colors.ink[700]}>{t('homes.stairs.diagram.plan')}</SvgText>
          <SvgText x={192} y={14} fontSize={11.5} fontWeight="600" fill={colors.ink[700]}>{t('homes.stairs.diagram.side')}</SvgText>
          {type === 'U' ? planU(idx) : type === 'L' ? planL(idx) : planStraight(idx)}
          {side(idx)}
        </Svg>
        <View style={{ marginTop: 8, gap: 4 }}>
          {parts.map((p, i) => (
            <View key={p} testID={`railing-part-${p}`} style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 8 }}>
              <View style={{ width: 18, height: 18, borderRadius: 9, backgroundColor: ACCENT, alignItems: 'center', justifyContent: 'center', marginTop: 1 }}>
                <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.white, fontSize: 11, fontWeight: '700' }}>{i + 1}</Text>
              </View>
              <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ flex: 1, color: colors.ink[700], fontSize: 12 }}>{label(p)}</Text>
            </View>
          ))}
        </View>
      </View>
    </View>
  );
}

/** Side view of the option pictures: five steps climbing right, 72 x 56. */
const OPT_MASS = 'M4 54V48H16V42H28V36H40V30H52V24H64V54Z';
const optY = (x: number, offset: number) => 48 - 0.5 * (x - 4) - offset; // parallel to the nosings
const optSteps = <Path d={OPT_MASS} fill={GREY} stroke={GREY_LINE} strokeWidth={1} strokeLinejoin="round" />;
const optRail = (offset: number, color = 'currentColor', width = 2.2) => <Line x1={4} y1={optY(4, offset)} x2={60} y2={optY(60, offset)} stroke={color} strokeWidth={width} strokeLinecap="round" />;
const optBalusterX = [8, 20, 32, 44, 56];
const optTop = (x: number) => 48 - 6 * Math.floor((x - 4) / 12);

const RAIL_SHAPES: Record<RailingOptionKind, ReactNode> = {
  NONE: (<>{optSteps}<Line x1={4} y1={optY(4, 15)} x2={60} y2={optY(60, 15)} stroke={GREY_LINE} strokeWidth={1.6} strokeDasharray="3 3" /></>),
  BALUSTER: (<>{optSteps}{optBalusterX.map((x) => <Line key={x} x1={x} x2={x} y1={optTop(x)} y2={optY(x, 15)} stroke={ACCENT} strokeWidth={1.6} />)}{optRail(15)}</>),
  GLASS: (<>{optSteps}<Polygon points={`4,48 60,${optY(60, 0)} 60,${optY(60, 15)} 4,${optY(4, 15)}`} fill={ACCENT} fillOpacity={0.22} stroke={ACCENT} strokeWidth={1.4} />{optRail(15)}</>),
  BAR: (<>{optSteps}{[5, 10, 15].map((o) => <Line key={o} x1={4} y1={optY(4, o)} x2={60} y2={optY(60, o)} stroke={ACCENT} strokeWidth={1.8} strokeLinecap="round" />)}<Line x1={5} y1={optY(4, 15) - 1} x2={5} y2={48} stroke="currentColor" strokeWidth={2.2} /><Line x1={59} y1={optY(60, 15)} x2={59} y2={optY(60, 0)} stroke="currentColor" strokeWidth={2.2} /></>),
  WALL: (<><Polygon points={`4,48 64,${optY(64, 0)} 64,2 4,2`} fill={WALL} stroke={GREY_LINE} strokeWidth={1} />{optSteps}{optRail(12, ACCENT, 2.4)}{[14, 36, 56].map((x) => <Line key={x} x1={x} x2={x} y1={optY(x, 12)} y2={optY(x, 12) + 5} stroke="currentColor" strokeWidth={1.4} />)}</>),
  TURNED: (<>{optSteps}{optBalusterX.map((x) => { const top = optTop(x); const bottom = optY(x, 15); const mid = (top + bottom) / 2; return <G key={x}><Line x1={x} x2={x} y1={top} y2={bottom} stroke={ACCENT} strokeWidth={1.2} /><Ellipse cx={x} cy={mid} rx={2.6} ry={4} fill={ACCENT} /><Line x1={x - 2} x2={x + 2} y1={top - 1} y2={top - 1} stroke={ACCENT} strokeWidth={1.4} /></G>; })}{optRail(15)}</>),
};

/** A small side-view picture of one railing kind for its option card: decorative (the card text is the name), 72 x 56, in `color` with one accent. */
export function RailingOptionPicture({ kind, color = colors.ink[950], width = 72, height = 56 }: { kind: RailingOptionKind; color?: string; width?: number; height?: number }) {
  return (
    <View testID={`railing-option-${kind}`} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Svg viewBox="0 0 72 56" width={width} height={height} color={color} fill="none">{RAIL_SHAPES[kind]}</Svg>
    </View>
  );
}

/** Well option pictures, 96 x 56: plan of the gap between the flights (left) and the side view of what stands there (right). */
const WELL_MASS = 'M54 50V44H61V38H68V32H75V26H82V20H89V50Z';
const wellPlan = (infill: ReactNode) => (
  <>
    <Rect x={4} y={6} width={14} height={44} fill={GREY} stroke={GREY_LINE} strokeWidth={1} />{treadsV(4, 18, 6, 50, 6)}
    <Rect x={32} y={6} width={14} height={44} fill={GREY} stroke={GREY_LINE} strokeWidth={1} />{treadsV(32, 46, 6, 50, 6)}
    {infill}
  </>
);
const wellSideBase = (
  <>
    <Line x1={54} y1={8} x2={92} y2={8} stroke={GREY_LINE} strokeWidth={1} strokeDasharray="2 3" />
    <Path d={WELL_MASS} fill={GREY} stroke={GREY_LINE} strokeWidth={1} strokeLinejoin="round" />
  </>
);
const wellY = (x: number, offset: number) => 44 - (6 / 7) * (x - 54) - offset;
const WELL_SHAPES: Record<WellOptionMode, ReactNode> = {
  OPEN: (<>{wellPlan(<Rect x={18} y={6} width={14} height={44} fill={ACCENT_SOFT} stroke={ACCENT} strokeWidth={1.2} strokeDasharray="3 2" />)}{wellSideBase}</>),
  COLUMN: (<>{wellPlan(<><Rect x={18} y={6} width={14} height={44} fill="none" stroke={GREY_LINE} strokeWidth={1} strokeDasharray="3 2" /><Circle cx={25} cy={28} r={4.5} fill={ACCENT} /></>)}{wellSideBase}<Rect x={68} y={8} width={5} height={24} fill={ACCENT} /></>),
  LOW_WALL: (<>{wellPlan(<Rect x={22.5} y={6} width={5} height={44} fill={ACCENT} />)}{wellSideBase}<Polygon points={`54,${wellY(54, 0)} 82,${wellY(82, 0)} 82,${wellY(82, 11)} 54,${wellY(54, 11)}`} fill={ACCENT} fillOpacity={0.45} stroke={ACCENT} strokeWidth={1.2} /><Line x1={54} y1={wellY(54, 11)} x2={82} y2={wellY(82, 11)} stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" /></>),
  FULL: (<>{wellPlan(<Rect x={18} y={6} width={14} height={44} fill={ACCENT} fillOpacity={0.45} stroke={ACCENT} strokeWidth={1.2} />)}{wellSideBase}<Polygon points={`54,${wellY(54, 0)} 82,${wellY(82, 0)} 82,8 54,8`} fill={ACCENT} fillOpacity={0.4} stroke={ACCENT} strokeWidth={1.2} /></>),
};

/** A small plan and side picture of one well option for its card: decorative, 96 x 56, in `color` with one accent. */
export function WellOptionPicture({ mode, color = colors.ink[950], width = 96, height = 56 }: { mode: WellOptionMode; color?: string; width?: number; height?: number }) {
  return (
    <View testID={`well-option-${mode}`} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Svg viewBox="0 0 96 56" width={width} height={height} color={color} fill="none">{WELL_SHAPES[mode]}</Svg>
    </View>
  );
}
