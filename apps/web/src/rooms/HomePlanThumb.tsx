import { House } from 'lucide-react';
import { defaultPlanLevel, homePlan } from '@keyif/scene-engine';
import { useHome } from './homes.api';

const W = 96;
const H = 72;
const PAD = 6;

/** P3-3b: non-interactive 96 x 72 outline of the placed, valid rooms of a home's default level. */
export function HomePlanThumb({ homeId, enabled = true }: { homeId: string; enabled?: boolean }) {
  const home = useHome(homeId, enabled).data;
  const icon = <House className="size-7 text-ink-300" aria-hidden />;
  const frame = 'flex shrink-0 items-center justify-center overflow-hidden rounded-lg bg-ink-100';
  // The lowest level with a placed, valid room; a lowest level holding only unplaced rooms must not give the icon.
  const placedLevels = new Set(home?.spaces.filter((s) => s.placed && !s.room.invalid && s.room.floorPolygon.length >= 3).map((s) => s.levelId));
  const level = home ? ([...home.levels].sort((a, b) => a.sortOrder - b.sortOrder).find((l) => placedLevels.has(l.id))?.id ?? defaultPlanLevel(home)) : null;
  const plan = home && level ? homePlan(home, level) : null;
  const rooms = plan?.rooms.filter((room) => room.placed && !room.invalid && room.polygon.length >= 3) ?? [];
  const bounds = plan?.bounds;
  if (!bounds || rooms.length === 0) return <div className={frame} style={{ width: W, height: H }} data-testid="home-thumb-icon">{icon}</div>;
  const spanX = Math.max(bounds.maxX - bounds.minX, 0.1);
  const spanZ = Math.max(bounds.maxZ - bounds.minZ, 0.1);
  const scale = Math.min((W - PAD * 2) / spanX, (H - PAD * 2) / spanZ);
  const ox = (W - spanX * scale) / 2 - bounds.minX * scale;
  const oy = (H - spanZ * scale) / 2 - bounds.minZ * scale;
  return (
    <div className={frame} style={{ width: W, height: H }}>
      <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} aria-hidden data-testid="home-thumb">
        {rooms.map((room) => (
          <polygon
            key={room.spaceId}
            points={room.polygon.map(([x, z]) => `${(x * scale + ox).toFixed(1)},${(z * scale + oy).toFixed(1)}`).join(' ')}
            className="fill-emerald-100 stroke-emerald-600"
            strokeWidth={1}
            strokeLinejoin="round"
          />
        ))}
      </svg>
    </div>
  );
}
