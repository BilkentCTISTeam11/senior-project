import { router } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Platform } from 'react-native';
import { useHostBridge } from '../embed/useHostBridge';
import { toast } from '../ui';
import {
  BUILT_ACTIONS,
  mapWebPathToRoute,
  type HostToWeb,
  type NavTarget,
  type WebToHost,
} from './bridge';

export type PerfSample = Extract<WebToHost, { type: 'perf' }>;
type EditorState = Omit<Extract<WebToHost, { type: 'editor/state' }>, 'type'>;

function closeEditor() {
  if (router.canGoBack()) router.back();
  else router.replace('/rooms');
}

/**
 * Message handling shared by the native WebView screen and the Expo web iframe screen.
 * `sendTokenOnReady`: the iframe cannot be injected before load, so the token follows `ready`.
 */
export function useEditorBridge(send: (message: HostToWeb) => void, options: { sendTokenOnReady: boolean }) {
  const { t } = useTranslation();
  const [perf, setPerf] = useState<PerfSample | null>(null);
  const editorState = useRef<EditorState | null>(null);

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

  const onPageMessage = useCallback((message: WebToHost) => {
    switch (message.type) {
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
  }, [requestLeave]);

  const bridge = useHostBridge(send, { ...options, onMessage: onPageMessage });
  const { resetReady: resetHostReady } = bridge;
  const resetReady = useCallback(() => { resetHostReady(); editorState.current = null; }, [resetHostReady]);
  return { ...bridge, perf, resetReady, editorState };
}
