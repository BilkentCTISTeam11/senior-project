import { useCallback, useEffect, useRef, useState } from 'react';
import i18n from '../i18n';
import { useSession } from '../auth/session';
import type { HostToWeb, WebToHost } from '../editor/protocol';
import { createHostBridgeCore } from './core';

export function useHostBridge(send: (message: HostToWeb) => void, options: {
  sendTokenOnReady: boolean;
  onMessage: (message: WebToHost) => void;
  onAuthError?: () => void;
}) {
  const [ready, setReady] = useState(false);
  const callbacks = useRef({ send, options });
  useEffect(() => { callbacks.current = { send, options }; }, [send, options]);
  const core = useRef<ReturnType<typeof createHostBridgeCore> | null>(null);
  useEffect(() => {
    const instance = createHostBridgeCore({
      send: (message) => callbacks.current.send(message),
      getToken: () => useSession.getState().getValidAccessToken(),
      refresh: () => useSession.getState().refresh(),
      locale: () => i18n.language === 'en' ? 'en' : 'tr',
      onReady: () => setReady(true),
      onMessage: (message) => callbacks.current.options.onMessage(message),
      onAuthError: () => callbacks.current.options.onAuthError?.(),
      sendTokenOnReady: options.sendTokenOnReady,
    });
    core.current = instance;
    return () => { instance.reset(); core.current = null; };
  }, [options.sendTokenOnReady]);
  useEffect(() => {
    const onChange = (lng: string) => callbacks.current.send({ type: 'locale', lng: lng === 'en' ? 'en' : 'tr' });
    i18n.on('languageChanged', onChange);
    return () => { i18n.off('languageChanged', onChange); };
  }, []);
  const onMessage = useCallback((raw: unknown) => { void core.current?.receive(raw); }, []);
  const resetReady = useCallback(() => { core.current?.reset(); setReady(false); }, []);
  return { ready, onMessage, resetReady };
}
