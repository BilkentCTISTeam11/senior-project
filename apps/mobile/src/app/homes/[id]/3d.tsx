import { router, useLocalSearchParams } from 'expo-router';
import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { Text, View } from 'react-native';
import { useHome } from '../../../capture/homeCapture.api';
import { useHomeRoomActions } from '../../../capture/useHomeRoomActions';
import { PanelWebView } from '../../../panel/PanelWebView';
import { AppBar, Screen, Spinner } from '../../../ui';

/** Keeps `/embed/home/${id}` a valid `PanelScope` (one path segment, no separators or dots); the panel trust is bound to it. */
const HOME_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** P3-3c: the saved home as a 3D dollhouse, the web `/embed/home/:id` view in the same WebView host as the role panels. */
export default function HomeDollhouseScreen() {
  const { t } = useTranslation();
  const { id } = useLocalSearchParams<{ id: string }>();
  const valid = typeof id === 'string' && HOME_ID.test(id);
  const home = useHome(valid ? id : '');
  const roomActions = useHomeRoomActions(home.data);
  const close = useCallback(() => { if (router.canGoBack()) router.back(); else router.replace('/rooms'); }, []);
  const title = home.data?.name || t('homes.dollhouseTitle');
  if (!valid) return <View style={{ flex: 1 }}><AppBar title={title} back onBack={close} /><Text accessibilityRole="alert">{t('homes.loadError')}</Text></View>;
  const path = `/embed/home/${id}` as const;
  // Wait for the first load so the URL does not change under a loading page; later saves bump updatedAt and reload it.
  if (!home.data && !home.isError) return <Screen padded={false}><AppBar title={title} back onBack={close} /><Spinner /></Screen>;
  const url = home.data ? `${path}?v=${encodeURIComponent(home.data.updatedAt)}` : path;
  return <View style={{ flex: 1 }}>
    <PanelWebView key={path} prefix={path} path={url} title={title} close={close} onHomeRoomSelected={roomActions.openBySpaceId} />
    {roomActions.element}
  </View>;
}
