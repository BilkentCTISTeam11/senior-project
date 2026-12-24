import { router } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Platform } from 'react-native';
import i18n from '../i18n';
import { useHostBridge } from '../embed/useHostBridge';
import { toast } from '../ui';
import {
  BUILT_ACTIONS,
  mapWebPathToRoute,
  type HostToWeb,
  type NavTarget,
  type WebToHost,
} from './bridge';
import { createImageTransfer } from './imageTransfer';
import { ackPendingPlacements, HANDOFF_ACK_TIMEOUT_MS, pendingPlacementsFor } from './pendingPlacements';
import { canShareImage, shareImage, sharingImage } from './shareImage';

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
export function useEditorBridge(send: (message: HostToWeb) => void, options: {
  sendTokenOnReady: boolean;
  designId?: string;
  /** Called with the first hand-off product when the page never acknowledged the hand-off (see `HANDOFF_ACK_TIMEOUT_MS`). */
  onHandoffTimeout?: (productId: string) => void;
}) {
  const { designId, onHandoffTimeout, ...hostOptions } = options;
  const timeoutCallback = useRef(onHandoffTimeout);
  useEffect(() => { timeoutCallback.current = onHandoffTimeout; }, [onHandoffTimeout]);
  const { t } = useTranslation();
  const [perf, setPerf] = useState<PerfSample | null>(null);
  const editorState = useRef<EditorState | null>(null);
  // GENEL-09: a rendered picture arrives in parts; once the page has said `share`, the app owns it and reports a failure itself.
  const sendRef = useRef(send);
  useEffect(() => { sendRef.current = send; }, [send]);
  const images = useRef<ReturnType<typeof createImageTransfer> | null>(null);
  useEffect(() => {
    const transfer = createImageTransfer({
      send: (message) => sendRef.current(message),
      deliver: async (image) => {
        try {
          if (await shareImage(image) === 'saved') toast.show(i18n.t('editor.image.saved'));
        } catch {
          toast.show(i18n.t('editor.image.failed'));
        }
      },
      lost: () => toast.show(i18n.t('editor.image.failed')),
      busy: sharingImage,
    });
    images.current = transfer;
    return () => { transfer.reset(); images.current = null; };
  }, []);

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
      case 'placePendingAck':
        // M9-1f part 2: the page took the hand-off (or had already); a stale id never drops a newer one.
        if (designId) ackPendingPlacements(designId, message.handoffId);
        break;
      case 'image/begin':
      case 'image/chunk':
      case 'image/end':
        // Only where `canShareImage` said so; else the page gets no answer and says it itself.
        if (canShareImage()) images.current?.receive(message);
        break;
      case 'perf':
        setPerf(message);
        console.log(`[perf] sample=${message.sample} window=${message.windowSec}s p50=${message.fps.p50} p10=${message.fps.p10} avg=${message.fps.avg}`);
        break;
      case 'error':
        if (__DEV__) console.warn('[editor] page error:', message.message);
        break;
    }
  }, [requestLeave, designId]);

  const bridge = useHostBridge(send, { ...hostOptions, onMessage: onPageMessage });
  const { resetReady: resetHostReady } = bridge;
  // M9-1f part 2: once per page `ready`, post the pending hand-off. It stays until the ack, so a page that reloads before acking gets it
  // again (the page ignores a handoffId it already handled and acks again).
  useEffect(() => {
    if (!bridge.ready || !designId) return;
    const pending = pendingPlacementsFor(designId);
    if (!pending) return;
    send({ type: 'placePending', designId, handoffId: pending.handoffId, productIds: pending.productIds, ...(pending.items ? { items: pending.items } : {}), source: pending.source });
    // No ack in time (an older web build rejects the message): drop the entry and hand the first product to the old `?place=` path.
    const timer = setTimeout(() => {
      const still = pendingPlacementsFor(designId);
      if (!still || still.handoffId !== pending.handoffId || !timeoutCallback.current) return;
      ackPendingPlacements(designId, still.handoffId);
      timeoutCallback.current(still.productIds[0]!);
    }, HANDOFF_ACK_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [bridge.ready, designId, send]);
  const resetReady = useCallback(() => { resetHostReady(); images.current?.reset(); editorState.current = null; }, [resetHostReady]);
  return { ...bridge, perf, resetReady, editorState };
}
