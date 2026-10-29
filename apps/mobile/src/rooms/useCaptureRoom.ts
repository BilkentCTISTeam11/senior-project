import { useCallback, useEffect, useRef, useState } from 'react';
import { useFocusEffect, useIsFocused } from 'expo-router';
import { useRoom } from './rooms.api';

export function useCaptureRoom(id: string, enabled: boolean) {
  const focused = useIsFocused();
  const lastFocusedRoom = useRef<string | null>(null);
  const [window, setWindow] = useState<{ id: string; status?: string | null; startedAt: number | null }>({ id, startedAt: null });
  const [expiredAt, setExpiredAt] = useState<number | null>(null);
  const { startedAt } = window;
  const room = useRoom(id, enabled, {
    refetchInterval: (query) => focused && query.state.data?.captureStatus === 'PENDING'
      && (startedAt === null || Date.now() - startedAt < 30_000) ? 3000 : false,
    refetchIntervalInBackground: false,
  });
  const status = room.data?.captureStatus;
  const statusRef = useRef(status);
  useEffect(() => { statusRef.current = status; }, [status]);
  // Track each transition into PENDING, including one returned after an editor save.
  if (window.id !== id || window.status !== status) {
    setWindow({ id, status, startedAt: status === 'PENDING' ? room.dataUpdatedAt : null });
  }
  const restart = useCallback(() => {
    setWindow((current) => ({ ...current, id, startedAt: Date.now() }));
    setExpiredAt(null);
  }, [id]);
  useEffect(() => {
    if (status !== 'PENDING' || startedAt === null) return;
    const timer = setTimeout(() => setExpiredAt(startedAt), Math.max(0, 30_000 - (Date.now() - startedAt)));
    return () => clearTimeout(timer);
  }, [status, startedAt]);
  const refetch = room.refetch;
  useFocusEffect(useCallback(() => {
    if (!enabled) return;
    if (statusRef.current === 'PENDING') restart();
    // useQuery handles the initial read; subsequent focuses refresh editor changes.
    if (lastFocusedRoom.current === id) void refetch();
    lastFocusedRoom.current = id;
  }, [id, enabled, refetch, restart]));
  const retry = useCallback(() => { restart(); void refetch(); }, [restart, refetch]);
  return { room, timedOut: status === 'PENDING' && startedAt !== null && expiredAt === startedAt, retry };
}
