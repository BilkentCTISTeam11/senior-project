import { useState } from 'react';
import { FloorPlanSvg } from './FloorPlanSvg';
import type { DesignView, RoomView } from './rooms.api';

/**
 * The picture of a room: the thumbnail of its most recently updated design that has one, else (or when it fails to load)
 * the floor plan. It fills its parent, which fixes the size, so nothing jumps.
 */
export function RoomPicture({ room, designs, planWidth, planHeight, planClassName }: {
  room: RoomView;
  designs: DesignView[];
  planWidth: number;
  planHeight: number;
  planClassName?: string;
}) {
  const url = designs
    .filter((design) => design.thumbnailUrl)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0]?.thumbnailUrl;
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  return url && url !== failedUrl ? (
    <img src={url} alt="" loading="lazy" decoding="async" onError={() => setFailedUrl(url)} className="size-full object-cover" />
  ) : (
    <FloorPlanSvg document={room.document} width={planWidth} height={planHeight} className={planClassName} />
  );
}
