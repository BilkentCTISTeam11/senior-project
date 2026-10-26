import type { Room } from '@keyif/api-client';
import Svg, { Polygon } from 'react-native-svg';

export function TemplateOutline({ room }: { room: Room }) {
  const polygon = room.document.floorPolygon;
  if (!Array.isArray(polygon)) return null;
  const points = polygon.filter((p): p is number[] => Array.isArray(p) && p.length >= 2).map((p) => [Number(p[0]), Number(p[1])]);
  if (points.length < 3 || points.some(([x, z]) => !Number.isFinite(x) || !Number.isFinite(z))) return null;
  const xs = points.map((p) => p[0]!); const zs = points.map((p) => p[1]!);
  const x = Math.min(...xs); const z = Math.min(...zs);
  const width = Math.max(1, Math.max(...xs) - x); const depth = Math.max(1, Math.max(...zs) - z);
  return <Svg width="100%" height={112} viewBox={`${x - .3} ${z - .3} ${width + .6} ${depth + .6}`} preserveAspectRatio="xMidYMid meet" accessibilityLabel={room.name}>
    <Polygon points={points.map(([px, pz]) => `${px},${pz}`).join(' ')} fill="#E8F3EF" stroke="#176F52" strokeWidth={.06} strokeLinejoin="round" />
  </Svg>;
}
