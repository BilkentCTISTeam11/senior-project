import { useRenderTag } from '../render/useRenderTag';
import { Html, Line } from '@react-three/drei';
import { useMemo } from 'react';
import { Vector3 } from 'three';

// Below the floating editor chrome (z-10+), like the other measurement labels.
const Z_RANGE: [number, number] = [5, 0];
const LABEL =
  'pointer-events-none select-none whitespace-nowrap rounded-full bg-ink-950/85 px-2 py-0.5 text-[10px] font-semibold text-ink-50 shadow';
const COLOR = '#0f766e'; // teal-700: reads on wood, paint and tile alike
const TICK = 0.05;

/**
 * 54-D: one architectural dimension line, `from` → `to` in the parent's frame, with short ticks
 * square to it at both ends (`tickAxis` picks their direction) and its length in cm at the middle.
 * Drawn over everything (no depth test), so a line along a box edge is never hidden by the box.
 */
export function DimensionLine({
  from,
  to,
  label,
  tickAxis = [0, 1, 0],
  testId,
}: {
  from: [number, number, number];
  to: [number, number, number];
  label: string;
  tickAxis?: [number, number, number];
  testId?: string;
}) {
  const { points, mid } = useMemo(() => {
    const a = new Vector3(...from);
    const b = new Vector3(...to);
    const tick = new Vector3(...tickAxis).normalize().multiplyScalar(TICK);
    return {
      mid: a.clone().lerp(b, 0.5).toArray() as [number, number, number],
      points: [
        [a.clone().sub(tick), a.clone().add(tick)],
        [a, b],
        [b.clone().sub(tick), b.clone().add(tick)],
      ].map((segment) => segment.map((v) => v.toArray() as [number, number, number])),
    };
  }, [from, to, tickAxis]);
  // LV-8i: lines and the label are editor-only; a per-instance tag (a measurement can sit under a placed item, whose fade writes userData).
  const line = useRenderTag('exclude', 'line');
  const labelTag = useRenderTag('exclude', 'label');
  return (
    <group {...labelTag}>
      {points.map((segment, i) => (
        <Line
          key={i}
          points={segment}
          color={COLOR}
          lineWidth={1.5}
          depthTest={false}
          toneMapped={false}
          transparent
          renderOrder={30}
          raycast={() => null}
          {...line}
        />
      ))}
      <Html center zIndexRange={Z_RANGE} pointerEvents="none" position={mid} {...labelTag}>
        <div className={LABEL} data-testid={testId} aria-hidden>
          {label}
        </div>
      </Html>
    </group>
  );
}
