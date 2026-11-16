import { useContext } from 'react';
import { QueryClientContext } from '@tanstack/react-query';
import type { PlanStair } from '@keyif/scene-engine';
import type { Vec2 } from '@keyif/scene-schema';
import { useEditorHomeStairs } from './useEditorHomeStairs';

const STROKE = '#5b5348';
/** Plan stroke of every railing line: the side rails and the wall handrail read the same (the wall handrail was a hairline, 0.014 m). */
const RAIL_WIDTH = 0.02;
const pts = (ring: readonly Vec2[]) => ring.map((p) => `${p[0]},${p[1]}`).join(' ');

/**
 * P3-6i: the home's stairs on the room editor's 2D plan, read-only and never hit-testable (`pointer-events: none`). Points are
 * already in the room frame (`RoomStairView.planStairs`). Lower level: the flight with its tread lines, the cut line and the
 * walking arrow; upper level: the stairwell opening (solid), the flight seen through it (dashed), the guard and the top edge.
 * Units are metres, like the rest of the plan.
 */
export function HomeStairsPlan({ stairs }: { stairs: readonly PlanStair[] }) {
  if (stairs.length === 0) return null;
  return (
    <g data-testid="home-stairs-plan" pointerEvents="none" aria-hidden>
      {stairs.map((s) => {
        const up = s.role === 'up';
        const arrow = s.arrow;
        return (
          <g key={s.connectionId} data-testid={`home-stair-plan-${s.connectionId}`} data-role={s.role} pointerEvents="none">
            {!up && s.stairwell.map((ring, i) => (
              <polygon key={`sw${i}`} data-testid="home-stair-plan-stairwell" points={pts(ring)} fill="#fbfaf7" stroke={STROKE} strokeWidth={0.03} strokeLinejoin="round" />
            ))}
            <polygon
              data-testid="home-stair-plan-footprint"
              points={pts(s.footprint)}
              fill={up ? '#ffffff' : 'none'}
              fillOpacity={0.6}
              stroke={STROKE}
              strokeWidth={0.03}
              strokeLinejoin="round"
              strokeDasharray={up ? undefined : '0.12 0.08'}
            />
            {s.well?.outline.map((ring, i) => (
              <polygon key={`wl${i}`} points={pts(ring)} fill="#fbfaf7" stroke={STROKE} strokeWidth={0.025} strokeLinejoin="round" />
            ))}
            {up && s.treadLines.map((l, i) => (
              <line key={`t${i}`} x1={l.a[0]} y1={l.a[1]} x2={l.b[0]} y2={l.b[1]} stroke={STROKE} strokeWidth={0.02} strokeDasharray={l.dashed ? '0.1 0.07' : undefined} />
            ))}
            {up && s.breakLine && (
              <line data-testid="home-stair-plan-break" x1={s.breakLine[0][0]} y1={s.breakLine[0][1]} x2={s.breakLine[1][0]} y2={s.breakLine[1][1]} stroke="#1f1b16" strokeWidth={0.035} />
            )}
            {!up && s.topEdge && (
              <line x1={s.topEdge[0][0]} y1={s.topEdge[0][1]} x2={s.topEdge[1][0]} y2={s.topEdge[1][1]} stroke="#1f1b16" strokeWidth={0.06} />
            )}
            {s.railings.map((rl, i) => rl.length >= 2 && (
              <polyline key={`rl${i}`} data-testid="home-stair-plan-railing" points={pts(rl)} fill="none" stroke={STROKE} strokeWidth={RAIL_WIDTH} />
            ))}
            {(s.wallRails ?? []).map((rl, i) => rl.length >= 2 && (
              <polyline key={`wr${i}`} data-testid="home-stair-plan-wall-rail" points={pts(rl)} fill="none" stroke={STROKE} strokeWidth={RAIL_WIDTH} strokeLinecap="round" />
            ))}
            {arrow.length >= 2 && <polyline points={pts(arrow)} fill="none" stroke="#047857" strokeWidth={0.035} />}
          </g>
        );
      })}
    </g>
  );
}

/**
 * Reads the room's stairs (`useEditorHomeStairs`) and draws them. Rendered only where a query client exists (always, in the
 * app); the plan itself stays usable without one.
 */
export function PlanHomeStairs() {
  if (!useContext(QueryClientContext)) return null;
  return <PlanHomeStairsInner />;
}

function PlanHomeStairsInner() {
  return <HomeStairsPlan stairs={useEditorHomeStairs().planStairs} />;
}
