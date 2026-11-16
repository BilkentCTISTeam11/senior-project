import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Text, View } from 'react-native';
import { useHome } from '../../../capture/homeCapture.api';
import { useHomeRoomActions } from '../../../capture/useHomeRoomActions';
import type { PanelHandle } from '../../../panel/handle';
import { PanelWebView } from '../../../panel/PanelWebView';
import { AppBar, Screen, Spinner, toast } from '../../../ui';

/** Keeps `/embed/home/${id}` a valid `PanelScope` (one path segment, no separators or dots); the panel trust is bound to it. */
const HOME_ID = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * P3-3c: the saved home as a 3D view, the web `/embed/home/:id` view (the P3-3e overview) in the same WebView host as the role panels.
 * `?auto=1` marks the open the home screen does by itself for a home with two or more rooms: if the page cannot load, this screen goes
 * back to the 2D plan underneath with a toast; opened with the 3D button it keeps the retry state instead.
 */
export default function HomeDollhouseScreen() {
  const { t } = useTranslation();
  const { id, auto } = useLocalSearchParams<{ id: string; auto?: string }>();
  const valid = typeof id === 'string' && HOME_ID.test(id);
  const home = useHome(valid ? id : '');
  // P3-6q: closing the room sheet deselects the room in the page, but only once the page is ready (it ignores everything before that).
  const page = useRef<PanelHandle | null>(null);
  const pageReady = useRef(false);
  const deselectInPage = useCallback(() => { if (pageReady.current) page.current?.sendToPage({ type: 'homeRoom/deselect' }); }, []);
  const roomActions = useHomeRoomActions(home.data, { onRoomDismissed: deselectInPage });
  // The page already cleared its own selection (second tap, level change): withdraw the sheet without answering with a deselect.
  const { closeSheet } = roomActions;
  const close = useCallback(() => { if (router.canGoBack()) router.back(); else router.replace('/rooms'); }, []);
  const fellBack = useRef(false);
  const loadFailed = useCallback((reason?: string) => {
    if (fellBack.current) return;
    fellBack.current = true;
    // The reason stays in the toast: without it a silent fall back to the plan looks like "the 3B is not there".
    toast.show(reason ? `${t('homes.view3dFailed')} (hata: ${reason})` : t('homes.view3dFailed'));
    close();
  }, [t, close]);
  const title = home.data?.name || t('homes.dollhouseTitle');
  if (!valid) return <View style={{ flex: 1 }}><AppBar title={title} back onBack={close} /><Text accessibilityRole="alert">{t('homes.loadError')}</Text></View>;
  const path = `/embed/home/${id}` as const;
  // Wait for the first load so the URL does not change under a loading page; later saves bump updatedAt and reload it.
  if (!home.data && !home.isError) return <Screen padded={false}><AppBar title={title} back onBack={close} /><Spinner /></Screen>;
  const url = home.data ? `${path}?v=${encodeURIComponent(home.data.updatedAt)}` : path;
  return <View style={{ flex: 1 }}>
    <PanelWebView key={path} prefix={path} path={url} title={title} close={close} onHomeRoomSelected={roomActions.openBySpaceId} onHomeRoomCleared={closeSheet}
      handleRef={page} onReady={() => { pageReady.current = true; }} onNotReady={() => { pageReady.current = false; }} onLoadFailed={auto === '1' ? loadFailed : undefined} />
    {roomActions.element}
  </View>;
}
