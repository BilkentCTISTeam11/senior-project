/**
 * Expo web build of the editor host (QA only): the web editor in an <iframe>. Nothing can be injected
 * before load, so the access token follows the page's `ready` message. Messages are origin-checked.
 */
import { Redirect, router, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';
import { useSession } from '../../auth/session';
import { WEB_URL } from '../../config';
import { editorLinkQuery, isNewRoomFlag, isValidEditorPanel, type EditorLinkOptions, editorUrl, isValidDesignId, validCompose, placementAmp, originOf, type HostToWeb } from '../../editor/bridge';
import { EditorStatus, PerfBadge } from '../../editor/EditorStatus';
import { useEditorBridge } from '../../editor/useEditorBridge';
import { colors } from '../../theme';

const webOrigin = originOf(WEB_URL) ?? WEB_URL;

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
  if (status === 'booting') return <EditorStatus error={null} onRetry={() => {}} onClose={closeEditor} />;
  return <EditorFrame panel={panel} focus={focus} place={place} compose={compose} newRoom={newRoom} designId={designId} />;
}

function EditorFrame({ designId, place, compose, newRoom, panel, focus }: { designId: string; place?: string; compose?: string; newRoom?: boolean } & EditorLinkOptions) {
  const { t } = useTranslation();
  const frameRef = useRef<HTMLIFrameElement>(null);
  const send = useCallback((message: HostToWeb) => {
    frameRef.current?.contentWindow?.postMessage(message, webOrigin);
  }, []);
  const bridge = useEditorBridge(send, { sendTokenOnReady: true, designId });
  const { onMessage } = bridge;

  useEffect(() => {
    const listener = (event: MessageEvent) => {
      if (event.origin !== webOrigin || event.source !== frameRef.current?.contentWindow) return;
      onMessage(event.data);
    };
    window.addEventListener('message', listener);
    return () => window.removeEventListener('message', listener);
  }, [onMessage]);

  return <View style={{ flex: 1, backgroundColor: colors.ink[100] }}>
    <iframe
      ref={frameRef}
      title={t('editor.frameTitle')}
      data-testid="editor-frame"
      src={editorUrl(WEB_URL, designId, { perf: __DEV__, appWeb: true, place, compose, newRoom, panel, focus })}
      style={{ flex: 1, width: '100%', height: '100%', border: 0 }}
      allow="fullscreen"
    />
    {!bridge.ready && <EditorStatus error={null} onRetry={() => {}} onClose={closeEditor} />}
    <PerfBadge perf={bridge.perf} />
  </View>;
}
