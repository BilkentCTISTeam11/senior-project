import { router } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Platform } from 'react-native';
import { useSession } from '../auth/session';
import { toast } from '../ui';
import {
  BUILT_ACTIONS,
  mapWebPathToRoute,
  parseWebToHost,
  type HostToWeb,
  type NavTarget,
  type WebToHost,
} from './bridge';

export type PerfSample = Extract<WebToHost, { type: 'perf' }>;
type EditorState = Omit<Extract<WebToHost, { type: 'editor/state' }>, 'type'>;
const REFRESH_LIMIT = 3;
const REFRESH_WINDOW_MS = 60_000;

function closeEditor() {
  if (router.canGoBack()) router.back();
  else router.replace('/rooms');
}

/**
 * Message handling shared by the native WebView screen and the Expo web iframe screen.
 * `sendTokenOnReady`: the iframe cannot be injected before load, so the token follows `ready`.
 */
export function useEditorBridge(send: (message: HostToWeb) => void, options: { sendTokenOnReady: boolean }) {
  const { t, i18n } = useTranslation();
  const [ready, setReady] = useState(false);
  const [perf, setPerf] = useState<PerfSample | null>(null);
  const editorState = useRef<EditorState | null>(null);
  const refreshInFlight = useRef(false);
  const refreshTimes = useRef<number[]>([]);
  const sendRef = useRef(send);
  useEffect(() => { sendRef.current = send; }, [send]);

  const leave = useCallback((target: NavTarget) => {
    closeEditor();
    if (target.kind !== 'route') return;
    if (BUILT_ACTIONS.has(target.action)) router.push(target.href as '/');
    else toast.show(t(`editor.planned.${target.action}`, { param: target.param ?? '' }));
  }, [t]);

  const requestLeave = useCallback((target: NavTarget) => {
    if (!editorState.current?.dirty) return leave(target);
    const title = t('editor.leaveTitle');
    const body = t('editor.leaveBody');
    if (Platform.OS === 'web') {
      if (window.confirm(`${title}\n\n${body}`)) leave(target);
      return;
    }
    Alert.alert(title, body, [
      { text: t('editor.stay'), style: 'cancel' },
      { text: t('editor.leave'), style: 'destructive', onPress: () => leave(target) },
    ]);
  }, [leave, t]);

  const onMessage = useCallback((raw: unknown) => {
    const message = parseWebToHost(raw);
    if (!message) {
      if (__DEV__) console.warn('[editor] ignored invalid web message', raw);
      return;
    }
    switch (message.type) {
      case 'ready':
        setReady(true);
        if (options.sendTokenOnReady) {
          void useSession.getState().getValidAccessToken()
            .then((accessToken) => {
              sendRef.current({ type: 'auth/token', accessToken });
              sendRef.current({ type: 'locale', lng: i18n.language === 'en' ? 'en' : 'tr' });
            })
            .catch(() => {});
        }
        break;
      case 'auth/refresh': {
        // The app is the only refresher (rotation + reuse detection). A transient failure sends nothing
        // and the page gives up after its own timeout.
        if (refreshInFlight.current) break;
        const now = Date.now();
        refreshTimes.current = refreshTimes.current.filter((time) => now - time < REFRESH_WINDOW_MS);
        if (refreshTimes.current.length >= REFRESH_LIMIT) {
          sendRef.current({ type: 'error', message: 'auth/refresh rate limit exceeded' });
          break;
        }
        refreshTimes.current.push(now);
        refreshInFlight.current = true;
        void useSession.getState().refresh()
          .then((accessToken) => sendRef.current({ type: 'auth/token', accessToken }))
          .catch(() => {})
          .finally(() => { refreshInFlight.current = false; });
        break;
      }
      case 'nav':
        requestLeave(mapWebPathToRoute(message.path, message.state));
        break;
      case 'editor/state':
        editorState.current = { dirty: message.dirty, saving: message.saving, version: message.version };
        break;
      case 'perf':
        setPerf(message);
        console.log(`[perf] sample=${message.sample} window=${message.windowSec}s p50=${message.fps.p50} p10=${message.fps.p10} avg=${message.fps.avg}`);
        break;
      case 'error':
        if (__DEV__) console.warn('[editor] page error:', message.message);
        break;
    }
  }, [i18n, options.sendTokenOnReady, requestLeave]);

  // Keep the page's language in step with the app.
  useEffect(() => {
    const onChange = (lng: string) => sendRef.current({ type: 'locale', lng: lng === 'en' ? 'en' : 'tr' });
    i18n.on('languageChanged', onChange);
    return () => { i18n.off('languageChanged', onChange); };
  }, [i18n]);

  const resetReady = useCallback(() => { setReady(false); editorState.current = null; }, []);

  return { ready, perf, onMessage, resetReady, editorState };
}
