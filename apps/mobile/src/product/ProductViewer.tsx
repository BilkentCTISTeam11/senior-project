import { useCallback, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Linking, View } from 'react-native';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';
import type { ShouldStartLoadRequest } from 'react-native-webview/lib/WebViewTypes';
import { WEB_URL } from '../config';
import { createWebViewTrust, originOf } from '../editor/bridge';
import { colors } from '../theme';
import { productViewerUrl } from './viewer';
import { useViewerState } from './useViewerState';
import { ViewerStatus } from './ViewerStatus';

const webOrigin = originOf(WEB_URL) ?? WEB_URL;

export function ProductViewer({ slug }: { slug: string }) {
  const { i18n } = useTranslation();
  const state = useViewerState();
  const { retry: retryViewer } = state;
  const trust = useRef(createWebViewTrust(webOrigin));
  const retry = useCallback(() => {
    trust.current.reset();
    retryViewer();
  }, [retryViewer]);
  const onNavigation = useCallback((request: ShouldStartLoadRequest) => {
    const decision = trust.current.navigation(request.url, request.isTopFrame);
    if (decision === 'external') void Linking.openURL(request.url).catch(() => {});
    return decision === 'allow';
  }, []);
  const onMessage = (event: WebViewMessageEvent) => {
    if (trust.current.acceptMessage(event.nativeEvent.url)) state.onMessage(event.nativeEvent.data);
  };
  return (
    <View style={{ flex: 1, backgroundColor: colors.ink[100] }}>
      {!state.error && (
        <WebView
          key={state.attempt}
          testID="product-3d-webview"
          source={{ uri: productViewerUrl(WEB_URL, slug, false, i18n.language) }}
          originWhitelist={[webOrigin]}
          onShouldStartLoadWithRequest={onNavigation}
          onMessage={onMessage}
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
          webviewDebuggingEnabled={__DEV__}
          onError={state.fail}
          onHttpError={(event) => {
            if (event.nativeEvent.statusCode >= 400) state.fail();
          }}
          onContentProcessDidTerminate={retry}
          onRenderProcessGone={retry}
          style={{ flex: 1, backgroundColor: colors.ink[100] }}
        />
      )}
      <ViewerStatus ready={state.ready} error={state.error} onRetry={retry} />
    </View>
  );
}
