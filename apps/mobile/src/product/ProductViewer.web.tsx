import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';
import { WEB_URL } from '../config';
import { colors } from '../theme';
import { productViewerUrl, trustedViewerFrame } from './viewer';
import { useViewerState } from './useViewerState';
import { ViewerStatus } from './ViewerStatus';

export function ProductViewer({ slug }: { slug: string }) {
  const { t, i18n } = useTranslation();
  const frame = useRef<HTMLIFrameElement>(null);
  const state = useViewerState();
  const { onMessage } = state;
  useEffect(() => {
    const listener = (event: MessageEvent) => {
      if (trustedViewerFrame(event.origin, event.source, frame.current?.contentWindow, WEB_URL))
        onMessage(event.data);
    };
    window.addEventListener('message', listener);
    return () => window.removeEventListener('message', listener);
  }, [onMessage]);
  return (
    <View style={{ flex: 1, backgroundColor: colors.ink[100] }}>
      {!state.error && (
        <iframe
          key={state.attempt}
          ref={frame}
          title={t('productPreview.frameTitle')}
          data-testid="product-3d-frame"
          src={productViewerUrl(WEB_URL, slug, true, i18n.language)}
          onError={state.fail}
          style={{ flex: 1, width: '100%', height: '100%', border: 0 }}
          allow="fullscreen"
        />
      )}
      <ViewerStatus ready={state.ready} error={state.error} onRetry={state.retry} />
    </View>
  );
}
