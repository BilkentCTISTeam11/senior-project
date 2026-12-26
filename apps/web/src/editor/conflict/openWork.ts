import { useAreaEdit } from '../areaEdit.store';
import { useDesignOpeningEdit } from '../designOpenings/designOpenings.store';
import { useDesignWallEdit } from '../designWalls/designWalls.store';
import { useDesignZoneEdit } from '../designZones/designZones.store';
import { useEditorStore } from '../editor.store';
import { useElectricalEdit } from '../electrical/electrical.store';
import { useOpeningMove } from '../openingMove';

/** GENEL-15: something begun that is not in the scene yet (a door to be confirmed, an open form, half an area): a load or a copy would lose it. */
export function unfinishedWork(): boolean {
  const s = useEditorStore.getState();
  const zone = useDesignZoneEdit.getState();
  return s.draftOpeningId !== null || Boolean(s.structureDrafts || s.kitchenDraft || s.storageDraft || s.modularSheet) || s.sheet === 'room' ||
    zone.points.length > 0 || zone.line !== null || useDesignWallEdit.getState().start !== null || useElectricalEdit.getState().placing !== null;
}

/** GENEL-15: a drag of any kind, in the scene or in one of the editors that keep their gesture for themselves. */
export function gestureRuns(): boolean {
  const s = useEditorStore.getState();
  return s.dragging || s.runDrag !== null || s.orbiting || useOpeningMove.getState().live !== null ||
    [useDesignZoneEdit, useDesignWallEdit, useDesignOpeningEdit, useAreaEdit, useElectricalEdit].some((edit) => edit.getState().gesture !== null);
}

/** Runs `changed` after every change of a store that the two answers above read; returns what ends it. */
export function subscribeOpenWork(changed: () => void): () => void {
  const ends = [useEditorStore, useDesignZoneEdit, useDesignWallEdit, useDesignOpeningEdit, useAreaEdit, useOpeningMove, useElectricalEdit].map((store) => store.subscribe(changed));
  return () => ends.forEach((end) => end());
}
