/** Expo web QA host. The iframe uses the same bridge, with token delivery on every ready. */
import { useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { View } from 'react-native';
import { WEB_URL } from '../config';
import { originOf } from '../embed/bridge';
import type { HostToWeb } from '../editor/protocol';
import { AppBar } from '../ui';
import { colors } from '../theme';
import i18next from '../i18n';
import { panelUrl } from './model';
import type { PanelWebViewProps } from './PanelWebView';
import { PanelStatus } from './PanelStatus';
import { usePanelBridge } from './usePanelBridge';

const origin = originOf(WEB_URL) ?? WEB_URL;
export function PanelWebView({ prefix, path, title, close, onHomeRoomSelected, onHomeRoomCleared, onBuildingUnitOpen, onDraftApplied, onCameraAzimuth, onStairDrag, onReady, onNotReady, handleRef, bare, onLoadFailed }: PanelWebViewProps) {
  const frame = useRef<HTMLIFrameElement | null>(null);
  const [mount, setMount] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const send = useCallback((message: HostToWeb) => frame.current?.contentWindow?.postMessage(message, origin), []);
  useImperativeHandle(handleRef, () => ({ sendToPage: send }), [send]);
  const leave = useCallback(() => { send({ type: 'auth/token', accessToken: null }); close(); }, [send, close]);
  const readyRef = useRef(false);
  const loadFailed = useRef(onLoadFailed);
  useEffect(() => { loadFailed.current = onLoadFailed; }, [onLoadFailed]);
  const fail = useCallback(() => {
    setError(i18next.t('panel.loadError'));
    if (!readyRef.current) loadFailed.current?.();
  }, []);
  const reload = useCallback(() => setMount((value) => value + 1), []);
  const bridge = usePanelBridge(prefix, send, { reload, close: leave, fail, homeRoomSelected: onHomeRoomSelected, homeRoomCleared: onHomeRoomCleared, buildingUnitOpen: onBuildingUnitOpen, onDraftApplied, onCameraAzimuth, onStairDrag });
  const { onMessage, ready, resetReady } = bridge;
  const readyCallback = useRef(onReady);
  useEffect(() => { readyCallback.current = onReady; }, [onReady]);
  const notReadyCallback = useRef(onNotReady);
  useEffect(() => { notReadyCallback.current = onNotReady; }, [onNotReady]);
  useEffect(() => { readyRef.current = ready; if (ready) readyCallback.current?.(); else notReadyCallback.current?.(); }, [ready]);
  const retry = useCallback(() => { setError(null); resetReady(); reload(); }, [resetReady, reload]);
  useEffect(() => {
    const listener = (event: MessageEvent) => {
      if (event.origin === origin && event.source === frame.current?.contentWindow) onMessage(event.data);
    };
    window.addEventListener('message', listener);
    return () => window.removeEventListener('message', listener);
  }, [onMessage]);
  useEffect(() => {
    if (ready || error) return;
    const timer = setTimeout(fail, 20_000);
    return () => clearTimeout(timer);
  }, [ready, error, fail, mount]);
  const attach = useCallback((element: HTMLIFrameElement | null) => {
    if (!element) frame.current?.contentWindow?.postMessage({ type: 'auth/token', accessToken: null }, origin);
    frame.current = element;
  }, []);
  return <View style={{ flex: 1, backgroundColor: colors.ink[50] }}>
    {!bare && <AppBar title={title} back onBack={() => { if (!ready || error) leave(); else bridge.back(); }} />}
    <View style={{ flex: 1 }}>
      <iframe key={mount} ref={attach} title={title} data-testid="panel-frame"
        src={panelUrl(WEB_URL, path, true)} style={{ width: '100%', height: '100%', border: 0 }}
        onError={fail} />
      {(!ready || error) && <PanelStatus error={error} retry={retry} />}
    </View>
  </View>;
}
