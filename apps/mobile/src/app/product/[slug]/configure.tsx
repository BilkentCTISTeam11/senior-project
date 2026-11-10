import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Linking, View } from 'react-native';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';
import type { ShouldStartLoadRequest } from 'react-native-webview/lib/WebViewTypes';
import { useProduct } from '../../../catalog/queries';
import { WEB_URL } from '../../../config';
import { createWebViewTrust, originOf } from '../../../editor/bridge';
import { configureEvent, configureUrl, productModular } from '../../../product/configure';
import { useViewerState } from '../../../product/useViewerState';
import { ViewerStatus } from '../../../product/ViewerStatus';
import { colors } from '../../../theme';
import { AppBar, Button, EmptyState, Screen, Spinner } from '../../../ui';

const webOrigin = originOf(WEB_URL) ?? WEB_URL;

export default function ConfigureProduct() {
  const { slug } = useLocalSearchParams<{ slug?: string }>();
  const { t } = useTranslation();
  const product = useProduct(slug);
  const p = product.data;
  return <Screen padded={false}>
    <AppBar title={p?.name ?? t('modular.configure')} back safeArea={false} />
    {product.isPending ? <Spinner />
      : product.isError || !p ? <EmptyState title={t('mobile.productUnavailable')} body={t('common.error')} action={<Button onPress={() => { void product.refetch(); }}>{t('common.retry')}</Button>} />
      : <ConfigureWebView productId={p.id} productSlug={p.slug} systemSlug={productModular(p)?.slug} />}
  </Screen>;
}

function ConfigureWebView({ productId, productSlug, systemSlug }: { productId: string; productSlug: string; systemSlug?: string }) {
  const { t, i18n } = useTranslation();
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
    if (!trust.current.acceptMessage(event.nativeEvent.url)) return;
    const message = configureEvent(event.nativeEvent.data);
    if (message?.kind === 'ready' || message?.kind === 'error') state.onMessage(event.nativeEvent.data);
    // Everything else (including `close`) is ignored: the configurator never pops the app navigator.
    else if (message?.kind === 'placeCompose') router.push({ pathname: '/product/[slug]/place', params: { slug: productSlug, compose: message.compose } });
    else if (message?.kind === 'product') router.push({ pathname: '/product/[slug]', params: { slug: message.slug } });
  };
  const uri = configureUrl(WEB_URL, systemSlug, productId, i18n.language);
  if (!uri) return <View style={{ flex: 1 }}><EmptyState title={t('modular.unavailable')} body={t('modular.unavailableBody')} /></View>;
  return (
    <View style={{ flex: 1, backgroundColor: colors.ink[100] }}>
      {!state.error && (
        <WebView
          key={state.attempt}
          testID="product-configure-webview"
          source={{ uri }}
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
