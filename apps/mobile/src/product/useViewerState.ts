import { useCallback, useEffect, useState } from 'react';
import { viewerMessage } from './viewer';

export function useViewerState() {
  const [ready, setReady] = useState(false);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const fail = useCallback(() => setError(true), []);
  const retry = useCallback(() => {
    setReady(false);
    setError(false);
    setAttempt((n) => n + 1);
  }, []);
  const onMessage = useCallback((raw: unknown) => {
    const message = viewerMessage(raw);
    if (message === 'ready') setReady(true);
    if (message === 'error') setError(true);
  }, []);
  useEffect(() => {
    if (ready || error) return;
    const timeout = setTimeout(fail, 30_000);
    return () => clearTimeout(timeout);
  }, [attempt, ready, error, fail]);
  return { ready, error, attempt, fail, retry, onMessage };
}
