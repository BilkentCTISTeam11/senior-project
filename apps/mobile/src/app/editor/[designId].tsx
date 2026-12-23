/**
 * M0-05 spike: the web R3F editor full screen inside react-native-webview. The app injects a fresh access
 * token before the page loads and is the only refresher; the page reports navigation, save state and FPS.
 */
import { Redirect, router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { BackHandler, Linking, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';
import type { ShouldStartLoadRequest } from 'react-native-webview/lib/WebViewTypes';
import { useSession } from '../../auth/session';
import i18next from '../../i18n';
import { WEB_URL } from '../../config';
import { createWebViewTrust, editorLinkQuery, isNewRoomFlag, isValidEditorPanel, type EditorLinkOptions, editorUrl, hostMessageScript, injectedBootstrap, isValidDesignId, validCompose, placementAmp, originOf, type HostToWeb } from '../../editor/bridge';
import { EditorStatus, PerfBadge } from '../../editor/EditorStatus';
import { canShareImage } from '../../editor/shareImage';
import { useEditorBridge } from '../../editor/useEditorBridge';
import { useOneShotPlace } from '../../editor/useOneShotPlace';
import { colors } from '../../theme';

const webOrigin = originOf(WEB_URL) ?? WEB_URL;
const READY_TIMEOUT_MS = 20_000;

function closeEditor() {
  if (router.canGoBack()) router.back();
  else router.replace('/rooms');
}

export default function EditorScreen() {
  const { designId, place: rawPlace, compose: rawCompose, panel: rawPanel, focus: rawFocus, newRoom: rawNewRoom } = useLocalSearchParams<{ designId: string; place?: string; compose?: string; panel?: string; focus?: string; newRoom?: string }>();
  const place = isValidDesignId(rawPlace) ? rawPlace : undefined;
  // MOD-4: the configured group draft rides along with `place`; the web editor decodes and validates it.
  const compose = place ? validCompose(rawCompose) : undefined;
  // CV2-16c2: a room just created from a template or the configurator; kept through login and every WebView reload.
  const newRoom = isNewRoomFlag(rawNewRoom);
  const panel = isValidEditorPanel(rawPanel) ? rawPanel : undefined;
  const focus = isValidDesignId(rawFocus) ? rawFocus : undefined;
  const status = useSession((state) => state.status);
  if (status === 'guest') {
    return <Redirect href={{ pathname: '/auth/login', params: { returnTo: `/editor/${isValidDesignId(designId) ? designId : ''}${`${newRoom ? '&newRoom=1' : ''}${placementAmp(place, compose)}${editorLinkQuery({ panel, focus })}`.replace(/^&/, '?')}` } }} />;
  }
  if (!isValidDesignId(designId)) return <Redirect href="/rooms" />;
  return <EditorWebView panel={panel} focus={focus} place={place} compose={compose} newRoom={newRoom} designId={designId} booting={status === 'booting'} />;
}

function EditorWebView({ designId, booting, place, compose, newRoom, panel, focus }: { designId: string; booting: boolean; place?: string; compose?: string; newRoom?: boolean } & EditorLinkOptions) {
  const { t, i18n } = useTranslation();
  const insets = useSafeAreaInsets();
  const webRef = useRef<WebView>(null);
  const trust = useRef(createWebViewTrust(webOrigin));
  const [token, setToken] = useState<string | null>(null);
  const [mount, setMount] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [loadedAt, setLoadedAt] = useState<number | null>(null);

  const send = useCallback((message: HostToWeb) => {
    if (!trust.current.canSend()) return;
    webRef.current?.injectJavaScript(hostMessageScript(message, webOrigin));
  }, []);
  const [fallbackPlace, setFallbackPlace] = useState<string | undefined>();
  const loadRef = useRef<() => void>(() => {});
  // M9-1f part 2: no ack for the hand-off (older web): reload once with the old single `?place=` intent so the product is not lost.
  const bridge = useEditorBridge(send, { sendTokenOnReady: false, designId, onHandoffTimeout: (productId) => { setFallbackPlace(productId); loadRef.current(); } });
  const { ready, resetReady, onMessage: handleMessage, perf } = bridge;
  // The `place` intent rides the first WebView only; a remount after the page was up must not replay it.
  const sourcePlace = useOneShotPlace(fallbackPlace ?? place, mount, ready);

  // A fresh token for every (re)load; the injected script only runs when the WebView mounts.
  // Stable across language changes (a new token would remount the page).
  const fetchToken = useCallback(() => useSession.getState().getValidAccessToken()
    .then((accessToken) => {
      if (!accessToken) { setError(i18next.t('editor.loadError')); return; }
      setToken(accessToken);
      setMount((n) => n + 1);
    })
    .catch(() => setError(i18next.t('editor.loadError'))), []);

  useEffect(() => { if (!booting) void fetchToken(); }, [booting, fetchToken]);

  const load = useCallback(() => {
    trust.current.reset();
    setError(null);
    setToken(null);
    setLoadedAt(null);
    resetReady();
    void fetchToken();
  }, [fetchToken, resetReady]);

  useEffect(() => { loadRef.current = load; }, [load]);

  // Page loaded but never said `ready` (script error, old web build): offer a retry.
  useEffect(() => {
    if (ready || loadedAt === null) return;
    const timer = setTimeout(() => setError(t('editor.noResponse')), READY_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [ready, loadedAt, t]);

  // Android back: the page closes its own panels first and asks to leave with `nav` when nothing is open.
  useFocusEffect(useCallback(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (!ready || error) return false;
      send({ type: 'host/back' });
      return true;
    });
    return () => sub.remove();
  }, [ready, error, send]));

  const onShouldStartLoadWithRequest = useCallback((request: ShouldStartLoadRequest) => {
    const decision = trust.current.navigation(request.url, request.isTopFrame);
    if (decision === 'external') void Linking.openURL(request.url).catch(() => {});
    return decision === 'allow';
  }, []);

  const onMessage = useCallback((event: WebViewMessageEvent) => {
    if (!trust.current.acceptMessage(event.nativeEvent.url)) return;
    handleMessage(event.nativeEvent.data);
  }, [handleMessage]);
  const fail = useCallback(() => setError(t('editor.loadError')), [t]);

  return <View style={{ flex: 1, paddingTop: insets.top, paddingBottom: insets.bottom, backgroundColor: colors.ink[100] }}>
    {token && !error && <WebView
      key={mount}
      ref={webRef}
      // Merge: M9's one-shot place (no replay on remount, hand-off fallback) + main's MOD-4 compose, which only rides with the
      // original `place` (a fallback product from the hand-off carries no configured draft).
      source={{ uri: editorUrl(WEB_URL, designId, { perf: __DEV__, place: sourcePlace, compose: sourcePlace && sourcePlace === place ? compose : undefined, newRoom, panel, focus }) }}
      injectedJavaScriptBeforeContentLoaded={injectedBootstrap({ accessToken: token, locale: i18n.language === 'en' ? 'en' : 'tr', ...(canShareImage() ? { shareImage: true } : {}) }, webOrigin)}
      injectedJavaScriptBeforeContentLoadedForMainFrameOnly
      onMessage={onMessage}
      originWhitelist={[webOrigin]}
      onShouldStartLoadWithRequest={onShouldStartLoadWithRequest}
      sharedCookiesEnabled={false}
      thirdPartyCookiesEnabled={false}
      javaScriptEnabled
      domStorageEnabled
      setSupportMultipleWindows={false}
      allowsBackForwardNavigationGestures={false}
      bounces={false}
      overScrollMode="never"
      contentInsetAdjustmentBehavior="never"
      setBuiltInZoomControls={false}
      // Task 65: no native text selection loupe, link preview or phone/address detection on the editor surface.
      // Page zoom itself is locked by the web page (useEditorGestureLock); `textInteractionEnabled` must be
      // confirmed on a device to still allow typing in the catalogue search and number fields.
      textInteractionEnabled={false}
      allowsLinkPreview={false}
      dataDetectorTypes="none"
      webviewDebuggingEnabled={__DEV__}
      onLoadStart={() => { trust.current.reset(); resetReady(); setLoadedAt(null); }}
      onLoadEnd={(event) => {
        trust.current.loaded(event.nativeEvent.url);
        setLoadedAt(Date.now());
      }}
      onError={fail}
      onHttpError={(event) => { if (event.nativeEvent.statusCode >= 500) fail(); }}
      onContentProcessDidTerminate={load}
      onRenderProcessGone={load}
      style={{ flex: 1, backgroundColor: colors.ink[100] }}
    />}
    {(!ready || error) && <EditorStatus error={error} onRetry={load} onClose={closeEditor} />}
    <PerfBadge perf={perf} />
  </View>;
}
