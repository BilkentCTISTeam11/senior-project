import { type MouseEvent, useId } from 'react';
import { useTranslation } from 'react-i18next';
import { doorSwingPolygon, formatLength, wallsOf, type LengthUnit, type WallSegment } from '@keyif/scene-engine';
import { type RoomDocument, type Vec2 } from '@keyif/scene-schema';
import { cn } from '../lib/cn';

interface FloorPlanSvgProps {
  document: RoomDocument;
  width: number;
  height: number;
  showDimensions?: boolean;
  /** Walls with a fault: red. */
  highlightEdges?: number[];
  /** Walls that are being talked about, whether they are right or wrong: the chosen one thick, those of a refused length dashed. */
  markedWalls?: readonly { index: number; as: 'chosen' | 'refused' }[];
  /** The unit of the wall lengths, written behind each. Without it they are metres with two decimals. */
  lengthUnit?: LengthUnit;
  className?: string;
  /** `along` is where on the wall the tap landed, in metres from the wall's start (absent when it cannot be measured). */
  onEdgeClick?: (edgeIndex: number, along?: number) => void;
  onDimensionClick?: (edgeIndex: number) => void;
  /** Draws each door/window's list number (1-based, in `document.openings` order) as a badge next to it. */
  numberOpenings?: boolean;
  /** The opening to emphasise (the card being hovered or edited). */
  activeOpeningId?: string | null;
  /** Makes every opening tappable; the page uses it to jump to that opening's card. */
  onOpeningClick?: (openingId: string) => void;
}

export function FloorPlanSvg({
  document,
  width,
  height,
  showDimensions = false,
  highlightEdges = [],
  markedWalls = [],
  lengthUnit,
  className,
  onEdgeClick,
  onDimensionClick,
  numberOpenings = false,
  activeOpeningId = null,
  onOpeningClick,
}: FloorPlanSvgProps) {
  const { t, i18n } = useTranslation();
  const markerId = useId().replace(/:/g, '');
  const polygon = document.floorPolygon;
  const minX = Math.min(...polygon.map(([x]) => x));
  const maxX = Math.max(...polygon.map(([x]) => x));
  const minZ = Math.min(...polygon.map(([, z]) => z));
  const maxZ = Math.max(...polygon.map(([, z]) => z));
  const padding = showDimensions ? 42 : 22;
  // `30000 mm` beside a wall that runs up or down needs more room than `30.00 m` did, or it would lie on the wall.
  const sidePadding = showDimensions && lengthUnit ? 76 : padding;
  const spanX = Math.max(maxX - minX, 0.1);
  const spanZ = Math.max(maxZ - minZ, 0.1);
  const scale = Math.min((width - sidePadding * 2) / spanX, (height - padding * 2) / spanZ);
  const offsetX = (width - spanX * scale) / 2 - minX * scale;
  const offsetY = (height - spanZ * scale) / 2 - minZ * scale;
  const point = ([x, z]: Vec2): [number, number] => [x * scale + offsetX, z * scale + offsetY];
  const walls = wallsOf(polygon);
  const edgeSet = new Set(highlightEdges);
  /** Only with a unit: its label stands beside the wall instead of centred on a point next to it. */
  const upright = (wall: WallSegment) => lengthUnit !== undefined && Math.abs(wall.inwardNormal[0]) > 0.7;
  const marked = (as: 'chosen' | 'refused') => new Set(markedWalls.filter((m) => m.as === as).map((m) => m.index));
  const [chosen, refused] = [marked('chosen'), marked('refused')];

  /**
   * Metres from the wall's start where a tap landed, projected onto the wall. The svg letterboxes its viewBox when a
   * max-height squeezes it ("meet"), so the pointer is mapped through the same uniform scale and centring offset.
   */
  const alongWall = (event: MouseEvent<SVGLineElement>, wall: WallSegment): number | undefined => {
    const rect = event.currentTarget.ownerSVGElement?.getBoundingClientRect();
    if (!rect || rect.width === 0 || rect.height === 0) return undefined;
    const fit = Math.min(rect.width / width, rect.height / height);
    const vx = (event.clientX - rect.left - (rect.width - width * fit) / 2) / fit;
    const vy = (event.clientY - rect.top - (rect.height - height * fit) / 2) / fit;
    const px = (vx - offsetX) / scale;
    const pz = (vy - offsetY) / scale;
    return (px - wall.start[0]) * wall.dir[0] + (pz - wall.start[1]) * wall.dir[1];
  };

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      width={width}
      height={height}
      role="img"
      className={cn('h-auto max-w-full', className)}
      aria-hidden
    >
      <defs>
        <marker id={markerId} markerWidth="5" markerHeight="5" refX="2.5" refY="2.5">
          <circle cx="2.5" cy="2.5" r="1.5" className="fill-accent-600" />
        </marker>
      </defs>
      <polygon
        points={polygon.map((value) => point(value).join(',')).join(' ')}
        className="fill-ink-50 stroke-none"
      />
      {walls.map((wall) => {
        const [x1, y1] = point(wall.start);
        const [x2, y2] = point(wall.end);
        const mx = (x1 + x2) / 2;
        const my = (y1 + y2) / 2;
        return (
          <g key={wall.index}>
            <line
              x1={x1}
              y1={y1}
              x2={x2}
              y2={y2}
              className={cn(
                'stroke-[4] stroke-ink-900',
                chosen.has(wall.index) && 'stroke-[8] stroke-emerald-600',
                (edgeSet.has(wall.index) || refused.has(wall.index)) && 'stroke-danger-600',
              )}
              strokeDasharray={refused.has(wall.index) ? '10 6' : undefined}
              data-marked={refused.has(wall.index) ? 'refused' : chosen.has(wall.index) ? 'chosen' : undefined}
            />
            {onEdgeClick && (
              <line
                x1={x1}
                y1={y1}
                x2={x2}
                y2={y2}
                className="cursor-pointer stroke-transparent stroke-[20]"
                onClick={(event) => onEdgeClick(wall.index, alongWall(event, wall))}
              />
            )}
            {showDimensions && (
              <text
                x={mx + wall.inwardNormal[0] * (upright(wall) ? -10 : -18)}
                y={my + wall.inwardNormal[1] * -18}
                textAnchor={upright(wall) ? (wall.inwardNormal[0] < 0 ? 'start' : 'end') : 'middle'}
                dominantBaseline="middle"
                className={cn(
                  'select-none fill-ink-700 text-[11px]',
                  onDimensionClick && 'cursor-pointer font-semibold underline',
                )}
                onClick={() => onDimensionClick?.(wall.index)}
              >
                {lengthUnit
                  ? t('rooms.units.length', { value: formatLength(wall.length, lengthUnit, i18n.resolvedLanguage ?? 'tr'), unit: lengthUnit })
                  : t('rooms.units.metres', { value: wall.length.toFixed(2) })}
              </text>
            )}
          </g>
        );
      })}
      {document.openings.map((opening, openingIndex) => {
        const wall = walls[opening.wallIndex];
        if (!wall) return null;
        const start: Vec2 = [
          wall.start[0] + wall.dir[0] * opening.offset,
          wall.start[1] + wall.dir[1] * opening.offset,
        ];
        const end: Vec2 = [
          wall.start[0] + wall.dir[0] * (opening.offset + opening.width),
          wall.start[1] + wall.dir[1] * (opening.offset + opening.width),
        ];
        const [sx, sy] = point(start);
        const [ex, ey] = point(end);
        const swing = opening.type === 'DOOR' ? doorSwingPolygon(polygon, opening) : null;
        const active = opening.id === activeOpeningId;
        // The badge sits just inside the room, centred on the opening, so it never covers the dimension labels outside.
        const bx = (sx + ex) / 2 + wall.inwardNormal[0] * 14;
        const by = (sy + ey) / 2 + wall.inwardNormal[1] * 14;
        return (
          <g key={opening.id} data-opening-id={opening.id} data-active={active || undefined}>
            {active && (
              <line
                x1={sx}
                y1={sy}
                x2={ex}
                y2={ey}
                strokeLinecap="round"
                className="stroke-[15] stroke-accent-100"
              />
            )}
            <line x1={sx} y1={sy} x2={ex} y2={ey} className="stroke-[7] stroke-white" />
            {opening.type === 'WINDOW' ? (
              <line
                x1={sx}
                y1={sy}
                x2={ex}
                y2={ey}
                className={cn('stroke-[5] stroke-accent-500', active && 'stroke-accent-600')}
              />
            ) : (
              <>
                <line
                  x1={sx}
                  y1={sy}
                  x2={ex}
                  y2={ey}
                  className={cn('stroke-[2] stroke-accent-600', active && 'stroke-[4]')}
                />
                {swing && (
                  <polyline
                    points={swing.map((value) => point(value).join(',')).join(' ')}
                    className={cn(
                      'fill-accent-100/50 stroke-accent-600 stroke-[1.5]',
                      active && 'fill-accent-100/90 stroke-[2.5]',
                    )}
                  />
                )}
              </>
            )}
            {numberOpenings && (
              <g className="pointer-events-none">
                <circle
                  cx={bx}
                  cy={by}
                  r={active ? 11 : 9}
                  className={cn(
                    'stroke-white stroke-[1.5]',
                    active ? 'fill-emerald-600' : 'fill-accent-600',
                  )}
                />
                <text
                  x={bx}
                  y={by}
                  textAnchor="middle"
                  dominantBaseline="central"
                  className="select-none fill-white text-[11px] font-semibold"
                >
                  {openingIndex + 1}
                </text>
              </g>
            )}
            {onOpeningClick && (
              <line
                data-testid={`plan-opening-${opening.id}`}
                x1={sx}
                y1={sy}
                x2={ex}
                y2={ey}
                strokeLinecap="round"
                className="cursor-pointer stroke-transparent stroke-[18]"
                onClick={() => onOpeningClick(opening.id)}
              />
            )}
          </g>
        );
      })}
      {polygon.map((value, index) => {
        const [cx, cy] = point(value);
        return (
          <circle
            key={index}
            cx={cx}
            cy={cy}
            r="4"
            markerEnd={`url(#${markerId})`}
            className="fill-accent-600"
          />
        );
      })}
    </svg>
  );
}
