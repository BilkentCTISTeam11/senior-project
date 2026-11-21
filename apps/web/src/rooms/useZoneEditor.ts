import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { polygonArea } from '@keyif/scene-engine';
import { homeToSpace, spaceToHome, type RoomType, type RoomZone, type Vec2 } from '@keyif/scene-schema';
import { api, isApiError } from '../api/client';
import type { HomeDetail } from './homes.api';
import { useUpdateRoom, type RoomView } from './rooms.api';
import {
  cutToZones, deleteZone, NAME_MAX, polygonToZones, sameZones, snapZonePoint, suggestedCuts, updateZone, zonesBody,
  type SideLabel, type ZoneErrorKey, type ZoneResult,
} from './zoneEdit';

/**
 * P3-4 S6: the state of zone management for ONE selected room of the home page. It writes `PATCH /rooms/:id { zones, baseUpdatedAt }`
 * only (the stored list with the change made, one request per save) and draws nothing itself: the plan reads `overlay`, the panel
 * reads the rest. The drawing is kept in the room frame; the plan reports clicks in the home frame, turned back here.
 */
export type ZoneMode = 'idle' | 'cut' | 'area';
export type ZoneError = ZoneErrorKey | 'changed' | 'save';

/** What the plan draws while a zone is being made (home frame, metres). */
export interface ZoneDrawOverlay {
  mode: 'cut' | 'area';
  points: readonly Vec2[];
  /** The snapped pointer position (a rubber band runs from the last point to it). */
  hover: { point: Vec2; kind: 'cut' | 'corner' | 'wall' | 'free' } | null;
  /** Suggested cuts (reflex corners), cut tool only. */
  suggestions: readonly (readonly [Vec2, Vec2])[];
  /** The zones the drawing would make, once it is complete. */
  preview: readonly { id: string; name: string; polygon: readonly Vec2[] }[];
}

export interface ZoneEditor {
  /** The selected room can have zones managed (placed, valid); false = the panel explains why not. */
  available: boolean;
  /** Drawing is possible now (the plan view is showing). */
  canDraw: boolean;
  roomName: string;
  zones: readonly RoomZone[];
  mode: ZoneMode;
  /** A zone is being drawn or named: the plan stops selecting rooms. */
  drawing: boolean;
  /** The points are all in; the names are asked. */
  naming: boolean;
  pointCount: number;
  sides: [SideLabel, SideLabel];
  setSide: (index: 0 | 1, patch: Partial<SideLabel>) => void;
  /** The result of the drawing as it stands (the zones it would add, or why not). */
  preview: ZoneResult | null;
  /** The preview is drawn with "1"/"2" for unnamed sides; `ready` = the real names are typed and the result is valid. */
  ready: boolean;
  error: ZoneError | null;
  busy: boolean;
  start: (mode: 'cut' | 'area') => void;
  cancel: () => void;
  closeArea: () => void;
  save: () => void;
  rename: (id: string, name: string) => void;
  retype: (id: string, roomType: RoomZone['roomType']) => void;
  remove: (id: string) => void;
  onPlanPoint: (point: Vec2) => void;
  onPlanHover: (point: Vec2 | null) => void;
  overlay: ZoneDrawOverlay | undefined;
}

const EMPTY_SIDE: SideLabel = { name: '', roomType: null };
const CLOSE_RADIUS = 0.3;
const NO_ZONES: readonly RoomZone[] = [];

export function useZoneEditor({ home, spaceId, canDraw }: { home: HomeDetail | undefined; spaceId: string | null; canDraw: boolean }): ZoneEditor {
  const queryClient = useQueryClient();
  const updateRoom = useUpdateRoom();
  const space = home?.spaces.find((s) => s.id === spaceId);
  const available = !!space && space.placed && !space.room.invalid && space.room.floorPolygon.length >= 3;
  const floor = useMemo(() => (space ? (space.room.floorPolygon as Vec2[]) : []), [space]);
  const zones = space?.room.zones ?? NO_ZONES;
  const [mode, setMode] = useState<ZoneMode>('idle');
  const [points, setPoints] = useState<Vec2[]>([]);
  const [naming, setNaming] = useState(false);
  const [sides, setSides] = useState<[SideLabel, SideLabel]>([EMPTY_SIDE, EMPTY_SIDE]);
  const [hover, setHover] = useState<ZoneDrawOverlay['hover']>(null);
  const [error, setError] = useState<ZoneError | null>(null);
  const [busy, setBusy] = useState(false);
  const [forSpace, setForSpace] = useState<string | null>(spaceId);
  const cuts = useMemo(() => (mode === 'cut' ? suggestedCuts(floor) : []), [mode, floor]);

  const reset = useCallback(() => {
    setMode('idle');
    setPoints([]);
    setNaming(false);
    setSides([EMPTY_SIDE, EMPTY_SIDE]);
    setHover(null);
  }, []);
  // Another room (or none) selected: whatever was being drawn is dropped.
  if (forSpace !== spaceId) {
    setForSpace(spaceId);
    reset();
    setError(null);
  }
  // The plan view left (or the layout mode started): a half-made zone does not stay behind.
  if (!canDraw && mode !== 'idle') reset();
  // Escape cancels the drawing, wherever the focus is.
  useEffect(() => {
    if (mode === 'idle') return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      reset();
      setError(null);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [mode, reset]);

  const spaceRoomType = (space?.roomType ?? null) as RoomType | null;
  /** The drawing as a result; an unnamed side is shown as "1"/"2" so the user sees both halves before naming them. */
  const compute = useCallback((fallback: boolean): ZoneResult | null => {
    if (!naming) return null;
    const name = (side: SideLabel, n: string) => ({ ...side, name: side.name.trim() || (fallback ? n : '') });
    if (mode === 'cut' && points.length === 2) {
      return cutToZones({ floor, existing: zones, cut: { a: points[0]!, b: points[1]! }, left: name(sides[0], '1'), right: name(sides[1], '2'), spaceRoomType });
    }
    if (mode === 'area' && points.length >= 3) return polygonToZones({ floor, existing: zones, points, label: name(sides[0], fallback ? '1' : '') });
    return null;
  }, [naming, mode, points, floor, zones, sides, spaceRoomType]);
  const preview = useMemo(() => compute(true), [compute]);
  const actual = useMemo(() => compute(false), [compute]);

  const toHome = useCallback((p: Vec2): Vec2 => {
    if (!space) return p;
    const h = spaceToHome(space, 0, p);
    return [h.x, h.z];
  }, [space]);

  const commit = useCallback(async (next: ZoneResult) => {
    if (!space) return;
    if (!next.ok) { setError(next.key); return; }
    setBusy(true);
    setError(null);
    try {
      // The home read carries no room version, so the room is read first: its zones must still be the ones the user was looking at.
      const fresh = await api<RoomView>(`/rooms/${space.room.id}`);
      // The zones were drawn against the floor the user saw: a changed floor (or changed zones) reloads instead of saving.
      const freshFloor = fresh.document.floorPolygon as Vec2[] | undefined;
      const sameFloor = !!freshFloor && freshFloor.length === floor.length && freshFloor.every((p, i) => Math.abs(p[0] - floor[i]![0]) < 1e-6 && Math.abs(p[1] - floor[i]![1]) < 1e-6);
      if (!sameFloor || !sameZones(fresh.document.zones, space.room.zones)) {
        void queryClient.invalidateQueries({ queryKey: ['homes'] });
        setError('changed');
        reset();
        return;
      }
      await updateRoom.mutateAsync({ id: space.room.id, input: zonesBody(next.zones, fresh.updatedAt) });
      reset();
    } catch (e) {
      const code = isApiError(e) ? e.code : undefined;
      if (code === 'ROOM_CHANGED' || code === 'HOME_CHANGED') {
        void queryClient.invalidateQueries({ queryKey: ['homes'] });
        setError('changed');
        reset();
      } else setError(code === 'ZONES_INVALID' ? 'invalid' : 'save');
    } finally {
      setBusy(false);
    }
  }, [space, floor, queryClient, updateRoom, reset]);

  const onPlanPoint = useCallback((homePoint: Vec2) => {
    if (!space || mode === 'idle' || naming || busy) return;
    const local = homeToSpace(space, homePoint) as Vec2;
    const snapped = snapZonePoint(floor, zones, cuts, local, { allowOutside: mode === 'area' });
    if (!snapped) return;
    const p = snapped.point;
    const last = points[points.length - 1];
    if (last && Math.hypot(p[0] - last[0], p[1] - last[1]) < 0.05) return;
    setError(null);
    if (mode === 'cut') {
      if (points.length === 0) setPoints([p]);
      else { setPoints([points[0]!, p]); setNaming(true); }
      return;
    }
    const first = points[0];
    if (first && points.length >= 3 && Math.hypot(p[0] - first[0], p[1] - first[1]) <= CLOSE_RADIUS) { setNaming(true); return; }
    setPoints([...points, p]);
  }, [space, mode, naming, busy, floor, zones, cuts, points]);

  const onPlanHover = useCallback((homePoint: Vec2 | null) => {
    if (!space || mode === 'idle' || naming || !homePoint) { setHover(null); return; }
    const snapped = snapZonePoint(floor, zones, cuts, homeToSpace(space, homePoint) as Vec2, { allowOutside: mode === 'area' });
    setHover(snapped);
  }, [space, mode, naming, floor, zones, cuts]);

  const overlay = useMemo<ZoneDrawOverlay | undefined>(() => {
    if (mode === 'idle' || !space) return undefined;
    return {
      mode,
      points: points.map(toHome),
      hover: hover ? { point: toHome(hover.point), kind: hover.kind } : null,
      suggestions: cuts.map((c) => [toHome(c.a), toHome(c.b)] as const),
      preview: preview?.ok ? preview.added.map((z) => ({ id: z.id, name: z.name, polygon: z.polygon.map(toHome) })) : [],
    };
  }, [mode, space, points, hover, cuts, preview, toHome]);

  const names = mode === 'cut' ? sides : [sides[0]];
  const ready = !!actual?.ok && names.every((s) => s.name.length <= NAME_MAX);
  return {
    available,
    canDraw,
    roomName: space?.room.name ?? '',
    zones,
    mode,
    drawing: mode !== 'idle',
    naming,
    pointCount: points.length,
    sides,
    setSide: (index, patch) => setSides((cur) => (index === 0 ? [{ ...cur[0], ...patch }, cur[1]] : [cur[0], { ...cur[1], ...patch }])),
    preview,
    ready,
    error,
    busy,
    start: (next) => { reset(); setError(null); setMode(next); },
    cancel: () => { reset(); setError(null); },
    closeArea: () => { if (mode === 'area' && points.length >= 3) setNaming(true); },
    save: () => { if (actual) void commit(actual); },
    rename: (id, name) => { void commit(updateZone(zones, id, { name }, floor)); },
    retype: (id, roomType) => { void commit(updateZone(zones, id, { roomType }, floor)); },
    remove: (id) => { void commit(deleteZone(zones, id, floor)); },
    onPlanPoint,
    onPlanHover,
    overlay,
  };
}

/** m² of a zone polygon (the panel's list shows what is stored; the area table has the net area). */
export const zoneArea = (zone: Pick<RoomZone, 'polygon'>): number => polygonArea(zone.polygon);
