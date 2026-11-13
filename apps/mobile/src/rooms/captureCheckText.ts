import type { Room } from '@keyif/api-client';
import { wallsOf } from '@keyif/scene-engine';
import { effectiveAnchor, toCaptureKey, type RoomDocument } from '@keyif/scene-schema';
import type { TFunction } from 'i18next';
import { captureCategoryName } from '../capture/captureCategoryName';
import { formatLength } from './configurator';

export type CaptureCheck = NonNullable<Room['captureReport']>['items'][number];
export const editorTab = (code: string) => ({ CEILING_HEIGHT: 'dimensions', DOOR_WIDTH: 'openings', OPENING_ABOVE_CEILING: 'openings', WALL_THICKNESS: 'structures' } as Record<string, string>)[code];
export const rescanOnly = (code: string) => ['CORNER_ANGLE', 'OBJECT_OUTSIDE', 'OBJECT_WALL_CROSSING'].includes(code);

export function captureCheckText(item: CaptureCheck, document: RoomDocument, t: TFunction, locale: string, objectNames?: string[]): string {
  const walls = wallsOf(document.floorPolygon);
  const metres = (value?: number) => typeof value === 'number' && Number.isFinite(value) ? formatLength(value, locale) : t('roomCheck.measurementUnknown');
  const cm = (value?: number) => typeof value === 'number' && Number.isFinite(value) ? Math.round(value * 100).toLocaleString(locale) : t('roomCheck.measurementUnknown');
  const opening = document.openings.find((entry) => entry.id === item.target.id);
  const index = document.capturedObjects.findIndex((entry) => entry.id === item.target.id);
  const object = document.capturedObjects[index];
  const nameAt = (at: number) => {
    const entry = document.capturedObjects[at];
    return entry ? `${objectNames?.[at] ?? captureCategoryName(entry.category, undefined, locale.startsWith('tr') ? 'tr' : 'en', entry.rawCategory) ?? entry.rawCategory ?? entry.category} #${at + 1}` : t('roomCheck.object');
  };
  const name = nameAt(index);
  const params = item.params;
  const openingName = opening ? t(`roomCheck.opening.${opening.type}`, { wall: metres(walls[opening.wallIndex]?.length) }) : t('roomCheck.openingUnknown');
  switch (item.code) {
    case 'CEILING_HEIGHT': return t('roomCheck.sentences.CEILING_HEIGHT', { height: metres(params.height) });
    case 'CORNER_ANGLE': {
      const wallIndex = item.target.index ?? -1;
      return t('roomCheck.sentences.CORNER_ANGLE', { wall: metres(walls[wallIndex]?.length), previous: metres(walls[(wallIndex + walls.length - 1) % walls.length]?.length), angle: Math.round(params.angle ?? 0) });
    }
    case 'DOOR_WIDTH': return t('roomCheck.sentences.DOOR_WIDTH', { opening: openingName, width: cm(params.width) });
    case 'WINDOW_SILL': return t('roomCheck.sentences.WINDOW_SILL', { opening: openingName, sill: cm(params.sillHeight) });
    case 'OPENING_ABOVE_CEILING': return t('roomCheck.sentences.OPENING_ABOVE_CEILING', { opening: openingName, top: metres(params.top), ceiling: metres(params.ceiling) });
    case 'WALL_THICKNESS': return t('roomCheck.sentences.WALL_THICKNESS', { thickness: cm(params.thickness) });
    case 'OBJECT_OUTSIDE': return t('roomCheck.sentences.OBJECT_OUTSIDE', { name, bottom: metres(params.bottom), top: metres(params.top), floor: metres(params.floor), ceiling: metres(params.ceiling) });
    case 'OBJECT_WALL_CROSSING': return t('roomCheck.sentences.OBJECT_WALL_CROSSING', { name, tolerance: cm(params.tolerance) });
    case 'OBJECT_ANCHOR': {
      if (!object) return t('roomCheck.sentences.unknown');
      const anchor = effectiveAnchor(object);
      const key = toCaptureKey(object.category, undefined, object.rawCategory);
      const needsCeiling = anchor === 'CEILING' || ['lighting.chandelier', 'lighting.spotlight'].includes(key);
      const needsWall = anchor === 'WALL' || key === 'lighting.wall_sconce';
      if (needsWall && needsCeiling) return t('roomCheck.sentences.OBJECT_ANCHOR_BOTH', { name, wallGap: cm(params.wallGap), gap: cm(params.gap), ceiling: metres(params.ceiling) });
      if (needsWall) return t('roomCheck.sentences.OBJECT_ANCHOR_WALL', { name, gap: cm(params.wallGap) });
      if (needsCeiling) return t('roomCheck.sentences.OBJECT_ANCHOR_CEILING', { name, gap: cm(params.gap), ceiling: metres(params.ceiling) });
      return t('roomCheck.sentences.unknown');
    }
    case 'OBJECT_OVERLAP': {
      // `otherIndex` is the other box's position in `capturedObjects` (report params are numbers only).
      const other = params.otherIndex;
      if (!object || typeof other !== 'number' || !document.capturedObjects[other]) return t('roomCheck.sentences.unknown');
      // `count` marks a cluster of same-category boxes (one question for the whole group).
      const sentence = params.duplicate ? 'OBJECT_OVERLAP_DUPLICATE' : params.count ? 'OBJECT_OVERLAP_CLUSTER' : 'OBJECT_OVERLAP';
      return t(`roomCheck.sentences.${sentence}`, { a: name, b: nameAt(other), count: params.count ?? 2 });
    }
    case 'OBJECT_OVERLAP_MORE': return t('roomCheck.sentences.OBJECT_OVERLAP_MORE', { count: params.count ?? 0 });
    case 'SPOT_CEILING_GAP': return t('roomCheck.sentences.SPOT_CEILING_GAP', { name, gap: cm(params.gap) });
    default: return t('roomCheck.sentences.unknown');
  }
}

type CaptureHighlight = {
  selectedWall?: number; highlightCorner?: number; highlightOpeningId?: string;
  highlightObjectId?: string; highlightOtherObjectId?: string; highlightStructureId?: string; highlightCeilingAreaId?: string;
};
export function captureCheckHighlight(item?: CaptureCheck, document?: RoomDocument): CaptureHighlight | undefined {
  const target = item?.target;
  if (!target) return;
  if (target.kind === 'wall' && Number.isInteger(target.index) && target.index! >= 0) {
    return item?.code === 'CORNER_ANGLE' ? { highlightCorner: target.index } : { selectedWall: target.index };
  }
  if (!target.id) return;
  switch (target.kind) {
    case 'opening': return { highlightOpeningId: target.id };
    case 'object': {
      // A pair check highlights both boxes: the target and the other one (`params.otherIndex`).
      const otherId = item?.code === 'OBJECT_OVERLAP' && typeof item.params.otherIndex === 'number' ? document?.capturedObjects[item.params.otherIndex]?.id : undefined;
      return otherId ? { highlightObjectId: target.id, highlightOtherObjectId: otherId } : { highlightObjectId: target.id };
    }
    case 'structure': return { highlightStructureId: target.id };
    case 'ceilingArea': return { highlightCeilingAreaId: target.id };
  }
}
