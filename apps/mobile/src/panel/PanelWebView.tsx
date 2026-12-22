import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useImperativeHandle, useRef, useState, type ReactNode, type Ref } from 'react';
import { useTranslation } from 'react-i18next';
import i18next from '../i18n';
import { BackHandler, Linking, Platform, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { WebView } from 'react-native-webview';
import { useSession } from '../auth/session';
import { WEB_URL } from '../config';
import { hostMessageScript, injectedBootstrap, originOf, originGuardedScript } from '../embed/bridge';
import { parseWebToHost, type HostToWeb } from '../editor/protocol';
import { X } from 'lucide-react-native';
import { AppBar, IconButton } from '../ui';
import { colors } from '../theme';
import { CLEAR_PANEL_STORAGE, createPanelTrust, isSameDocumentHistoryUpdate, panelOpenWindow, panelUrl, isPanelPasswordPath, type PanelScope } from './model';
import { PanelStatus } from './PanelStatus';
import { usePanelBridge } from './usePanelBridge';
import { useStepUpPrompt } from './StepUpPrompt';
import type { PanelHandle } from './handle';

const origin = originOf(WEB_URL) ?? WEB_URL;

export interface PanelWebViewProps {
  prefix: PanelScope; path: string; title: string; close: () => void; onHomeRoomSelected?: (spaceId: string, action: 'design' | 'menu') => void;
  /** P3-6q: the page's open room was cleared there (second tap, level change); the host may close what it showed for that room. */
  onHomeRoomCleared?: () => void;
  /** P3-8a R3-8: the building page's "Evi aç" (`buildingUnit/open`): open this unit's home. */
  onBuildingUnitOpen?: (homeId: string) => void;
  /** P3-6g: the page confirmed it shows a draft revision. */
  onDraftApplied?: (rev: number) => void;
  /** P3-6h: the 3B camera azimuth (radians) the page reports while the user orbits. */
  onCameraAzimuth?: (azimuth: number) => void;
  /** P3-6h: the draft stair is dragged in 3B (see `usePanelBridge`). */
  onStairDrag?: (point: [number, number], phase: 'start' | 'move' | 'end' | 'cancel') => void;
  /** The page is ready (again after each reload): resend the latest draft. */
  onReady?: () => void;
  /** The page is not ready (on mount and whenever a reload drops it): hosts reset state tied to the page. */
  onNotReady?: () => void;
  /** `sendToPage(message)` posts a host message to the page, only while its main document is trusted. */
  handleRef?: Ref<PanelHandle>;
  /** Embedded preview (P3-6g): no app bar, no hardware-back capture, no bottom inset; the host screen owns navigation. */
  bare?: boolean;
  /** The page failed to load before it ever became ready (load error, HTTP error, no ready within 20 s). Not called once it was ready. */
  onLoadFailed?: (reason?: string) => void;
  /** The page's current in-panel path changed (bridge `nav`, document load, Android history update). Seed it with `path`. */
  onPanelPath?: (path: string) => void;
  /** The page asked to start the 3D scan for a product (`scan` message). Absent = ignored. */
  onScanProduct?: (productId: string) => void;
  /** OC-37: the model preview page shows its model, or cannot (`photoModelPreview` message). */
  onModelPreview?: (state: 'shown' | 'failed') => void;
  /** Extra app bar actions, shown before Close. */
  headerActions?: ReactNode;
}

export function PanelWebView({ prefix, path, title, close, onHomeRoomSelected, onHomeRoomCleared, onBuildingUnitOpen, onDraftApplied, onCameraAzimuth, onStairDrag, onReady, onNotReady, handleRef, bare, onLoadFailed, onPanelPath, onScanProduct, onModelPreview, headerActions }: PanelWebViewProps) {
  const { t, i18n } = useTranslation();
  const insets = useSafeAreaInsets();
  const webRef = useRef<WebView | null>(null);
  const pendingReady = useRef<string | null>(null);
  const trust = useRef(createPanelTrust(origin, prefix));
  const [token, setToken] = useState<string | null>(null);

  const [mount, setMount] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [loadedAt, setLoadedAt] = useState<number | null>(null);
  const send = useCallback((message: HostToWeb) => {
    if (trust.current.canSend()) webRef.current?.injectJavaScript(hostMessageScript(message, origin));
  }, []);
  useImperativeHandle(handleRef, () => ({ sendToPage: send }), [send]);
  const clear = useCallback(() => {
    // Best effort: a crashed/detaching content process must never prevent closing.
    try {
      if (trust.current.canSend()) webRef.current?.injectJavaScript(originGuardedScript(origin, CLEAR_PANEL_STORAGE));
    } catch { /* Next embed load clears storage; the remaining access token expires within 15 minutes. */ }
  }, []);
  // Clear on explicit close and on Stack unmount (including session expiry).
  const attach = useCallback((view: WebView | null) => {
    if (!view) clear();
    webRef.current = view;
  }, [clear]);
  const leave = useCallback(() => { clear(); close(); }, [clear, close]);
  const readyRef = useRef(false);
  const loadFailed = useRef(onLoadFailed);
  useEffect(() => { loadFailed.current = onLoadFailed; }, [onLoadFailed]);
  // The owner could not tell why a 3B stayed empty: the failure reason is logged and shown under the generic text ("hata: ...").
  const pathRef = useRef(path);
  useEffect(() => { pathRef.current = path; }, [path]);
  const fail = useCallback((reason?: string) => {
    const detail = typeof reason === 'string' && reason ? reason : 'bilinmiyor';
    console.warn(`[panel] ${panelUrl(WEB_URL, pathRef.current)} hata: ${detail} (ready=${String(readyRef.current)})`);
    setError(`${i18next.t('panel.loadError')} (hata: ${detail})`);
    if (!readyRef.current) loadFailed.current?.(detail);
  }, []);
  const reload = useCallback(() => webRef.current?.reload(), []);
  // M4: the page's `auth/stepUp` is answered with a native prompt (the code is never typed into the WebView).
  const stepUpPrompt = useStepUpPrompt();
  const bridge = usePanelBridge(prefix, send, { reload, close: leave, fail, homeRoomSelected: onHomeRoomSelected, homeRoomCleared: onHomeRoomCleared, buildingUnitOpen: onBuildingUnitOpen, onDraftApplied, onCameraAzimuth, onStairDrag, stepUp: stepUpPrompt.ask, onPanelPath, onScanProduct, onModelPreview });
  const followUrl = (url: string) => { if (onPanelPath && originOf(url) === origin) onPanelPath(url.slice(origin.length) || '/'); };
  const { ready, resetReady, onMessage, back } = bridge;
  const readyCallback = useRef(onReady);
  useEffect(() => { readyCallback.current = onReady; }, [onReady]);
  const notReadyCallback = useRef(onNotReady);
  useEffect(() => { notReadyCallback.current = onNotReady; }, [onNotReady]);
  useEffect(() => { readyRef.current = ready; if (ready) readyCallback.current?.(); else notReadyCallback.current?.(); }, [ready]);
  const fetchToken = useCallback(() => useSession.getState().getValidAccessToken().then((fresh) => {
    if (!fresh) { fail('oturum anahtarı yok'); return; }
    setToken(fresh);
    setMount((value) => value + 1);
  }).catch((cause: unknown) => fail(cause instanceof Error ? cause.message : 'oturum anahtarı alınamadı')), [fail]);
  const load = useCallback(() => {
    clear();
    trust.current.reset();
    resetReady();
    setError(null);
    setToken(null);
    setLoadedAt(null);
    void fetchToken();
  }, [clear, resetReady, fetchToken]);
  useEffect(() => { void fetchToken(); }, [fetchToken]);
  useEffect(() => {
    // Counts from the moment the WebView is mounted (token present), so a page that never reports a load end (blocked or unreachable host) also ends in an error.
    if (ready || !token || error) return;
    const timer = setTimeout(() => fail(loadedAt === null ? 'sayfa yüklenmedi (20 sn)' : 'sayfa hazır olmadı (20 sn)'), 20_000);
    return () => clearTimeout(timer);
  }, [ready, token, loadedAt, error, fail]);
  const headerBack = useCallback(() => { if (!ready || error) leave(); else back(); }, [ready, error, leave, back]);
  useFocusEffect(useCallback(() => {
    if (bare) return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => { headerBack(); return true; });
    return () => subscription.remove();
  }, [headerBack, bare]));

  return <View style={{ flex: 1, paddingBottom: bare ? 0 : insets.bottom, backgroundColor: colors.ink[50] }}>
    {/* Back walks the web history; Close leaves the panel in one tap from any depth. */}
    {!bare && <AppBar title={title} back onBack={headerBack} actions={<>{headerActions}<IconButton testID="panel-close" icon={<X color={colors.ink[700]} size={22} />} accessibilityLabel={t('common.close')} onPress={leave} /></>} />}
    <View style={{ flex: 1 }}>
      {token && <WebView
        key={mount}
        ref={attach}
        source={{ uri: panelUrl(WEB_URL, path) }}
        injectedJavaScriptBeforeContentLoaded={injectedBootstrap({ locale: i18n.language === 'en' ? 'en' : 'tr', stepUp: true }, origin)}
        injectedJavaScriptBeforeContentLoadedForMainFrameOnly
        originWhitelist={['*']}
        onShouldStartLoadWithRequest={(request) => {
          const decision = trust.current.navigation(request.url, request.isTopFrame);
          if (request.isTopFrame !== false && originOf(request.url) === origin && decision === 'block') {
            onMessage({ type: 'nav', path: request.url.slice(origin.length) });
          }
          if (decision === 'external') void Linking.openURL(request.url).catch(() => {});
          return decision === 'allow';
        }}
        onOpenWindow={(event) => {
          const target = event.nativeEvent.targetUrl;
          const decision = panelOpenWindow(target, origin, prefix);
          if (decision === 'allow') webRef.current?.injectJavaScript(originGuardedScript(origin, `location.assign(${JSON.stringify(target)});`));
          else if (originOf(target) === origin && isPanelPasswordPath(target.slice(origin.length))) onMessage({ type: 'nav', path: target.slice(origin.length) });
          else if (decision === 'external') void Linking.openURL(target).catch(() => {});
        }}
        onMessage={(event) => {
          const { url, data } = event.nativeEvent;
          if (trust.current.acceptMessage(url)) onMessage(data);
          else if (originOf(url) === origin && /^https?:\/\/[^/?#\s]+\/?$/i.test(url) && parseWebToHost(data)?.type === 'ready') {
            // Android can emit ready before load end. Defer its origin-only message until the main
            // document is verified, without accepting it or releasing a token during the load.
            pendingReady.current = data;
          }
        }}
        onLoadStart={(event) => {
          // Android also reports every in-page history change (SPA pushState) as a load start, with the page
          // already loaded and no load end afterwards. That is the same document: keep the bridge, only follow
          // the new URL. A real document load always resets the trust and the ready state.
          if (isSameDocumentHistoryUpdate(Platform.OS, event.nativeEvent)) { trust.current.loaded(event.nativeEvent.url); followUrl(event.nativeEvent.url); return; }
          trust.current.reset(); pendingReady.current = null; bridge.onLoadStart(); resetReady(); setLoadedAt(null);
        }}
        onLoadEnd={(event) => {
          trust.current.loaded(event.nativeEvent.url);
          followUrl(event.nativeEvent.url);
          setLoadedAt(Date.now());
          if (pendingReady.current && trust.current.canSend()) {
            onMessage(pendingReady.current);
            pendingReady.current = null;
          }
        }}
        onError={(event) => fail(event.nativeEvent?.description || 'ağ hatası')}
        onHttpError={(event) => { if (event.nativeEvent.statusCode >= 400) fail(`HTTP ${event.nativeEvent.statusCode}`); }}
        onContentProcessDidTerminate={load}
        onRenderProcessGone={load}
        sharedCookiesEnabled={false}
        thirdPartyCookiesEnabled={false}
        javaScriptEnabled domStorageEnabled setSupportMultipleWindows
        allowsBackForwardNavigationGestures={false}
        contentInsetAdjustmentBehavior="never" bounces={false} overScrollMode="never"
        webviewDebuggingEnabled={__DEV__}
        style={{ flex: 1 }}
      />}
      {(!token || !ready || error) && <PanelStatus error={error} retry={load} />}
    </View>
    {stepUpPrompt.prompt}
  </View>;
}
