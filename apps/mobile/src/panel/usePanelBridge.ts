import { router } from 'expo-router';
import { useCallback, useEffect, useRef } from 'react';
import { useSession } from '../auth/session';
import i18n from '../i18n';
import { toast } from '../ui';
import { parseWebToHost, type HostToWeb, type WebToHost } from '../editor/protocol';
import { useHostBridge } from '../embed/useHostBridge';
import { createPanelActions, isPanelLocation, type PanelScope } from './model';

export function usePanelBridge(prefix: PanelScope, send: (message: HostToWeb) => void, options: {
  reload: () => void; close: () => void; fail: (reason?: string) => void; homeRoomSelected?: (spaceId: string, action: 'design' | 'menu') => void;
  /** P3-6q: the page's open room was cleared (second tap, level change, or its answer to our `homeRoom/deselect`). */
  homeRoomCleared?: () => void;
  /** P3-8a R3-8: "Evi aç" on a unit of the building view; the screen validates the id and opens that home. */
  buildingUnitOpen?: (homeId: string) => void;
  /** P3-6g: the 3D embed showed draft revision `rev`. */
  onDraftApplied?: (rev: number) => void;
  /** The 3B camera azimuth (radians, camera-to-target direction on XZ): the stair arrows follow the screen. */
  onCameraAzimuth?: (azimuth: number) => void;
  /** P3-6h: the draft stair is dragged in 3B; `point` is the pointer's ray on the stair's floor plane, home metres `[x, z]` (raw pointer). */
  onStairDrag?: (point: [number, number], phase: 'start' | 'move' | 'end' | 'cancel') => void;
  /** The page moved to another location inside this panel (the web posts `nav` on every in-panel history change). */
  onPanelPath?: (path: string) => void;
  /** The page asked to start the 3D scan for a product. Absent = ignored (only the vendor panel passes it, when scanning is available). */
  onScanProduct?: (productId: string) => void;
  /** OC-37: the model preview page shows its model, or cannot. */
  onModelPreview?: (state: 'shown' | 'failed') => void;
  /**
   * M4: the page's `auth/stepUp` (a risky action answered 403 STEP_UP_REQUIRED). Shows the native prompt and resolves true once
   * POST /auth/step-up passed. Without it the page is told `ok: false`.
   */
  stepUp?: (method: 'totp' | 'password') => Promise<boolean>;
}) {
  const callbacks = useRef({ send, options });
  useEffect(() => { callbacks.current = { send, options }; }, [send, options]);
  const backTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelBack = useCallback(() => {
    if (backTimer.current) clearTimeout(backTimer.current);
    backTimer.current = null;
  }, []);
  useEffect(() => cancelBack, [cancelBack]);
  const actions = useRef<ReturnType<typeof createPanelActions> | null>(null);
  useEffect(() => {
    const instance = createPanelActions({
      prefix,
      send: (message) => callbacks.current.send(message),
      refresh: () => useSession.getState().refresh(),
      signOut: async () => {
        // refresh() already emits expiry for terminal API failures. A transient failure here must also
        // end the session after the one permitted recovery, as required by the panel contract.
        if (useSession.getState().status !== 'authenticated') return;
        await useSession.getState().logout().catch(() => {});
        toast.show(i18n.t('login.sessionExpired'));
      },
      reload: () => callbacks.current.options.reload(),
      close: () => callbacks.current.options.close(),
      openPassword: () => { callbacks.current.options.close(); router.push('/settings/password'); },
    });
    actions.current = instance;
    return () => { instance.dispose(); actions.current = null; };
  }, [prefix]);
  const onPageMessage = useCallback((message: WebToHost) => {
    if (message.type === 'nav') {
      cancelBack();
      if (isPanelLocation(message.path, prefix)) callbacks.current.options.onPanelPath?.(message.path);
      void actions.current?.nav(message.path);
    }
    else if (message.type === 'scan') { if (prefix === '/vendor') callbacks.current.options.onScanProduct?.(message.productId); }
    else if (message.type === 'photoModelPreview') callbacks.current.options.onModelPreview?.(message.state);
    else if (message.type === 'homeRoom/selected') callbacks.current.options.homeRoomSelected?.(message.spaceId, message.action ?? 'menu');
    else if (message.type === 'homeRoom/cleared') callbacks.current.options.homeRoomCleared?.();
    else if (message.type === 'buildingUnit/open') callbacks.current.options.buildingUnitOpen?.(message.homeId);
    else if (message.type === 'homeStair/draftApplied') callbacks.current.options.onDraftApplied?.(message.rev);
    else if (message.type === 'homeStair/camera') callbacks.current.options.onCameraAzimuth?.(message.azimuth);
    else if (message.type === 'homeStair/drag') callbacks.current.options.onStairDrag?.(message.point, message.phase);
    else if (message.type === 'error') callbacks.current.options.fail('sayfa hata bildirdi');
  }, [cancelBack, prefix]);
  const onAuthError = useCallback(() => callbacks.current.options.fail('yetkilendirme reddedildi'), []);
  const stepUp = useCallback((method: 'totp' | 'password') => callbacks.current.options.stepUp?.(method) ?? Promise.resolve(false), []);
  const bridge = useHostBridge(send, { sendTokenOnReady: true, onMessage: onPageMessage, onAuthError, stepUp });
  const back = useCallback(() => {
    cancelBack();
    backTimer.current = setTimeout(() => { backTimer.current = null; callbacks.current.options.close(); }, 1_500);
    actions.current?.back();
  }, [cancelBack]);
  const { onMessage: receive } = bridge;
  // Cancel synchronously when nav arrives, before asynchronous host processing.
  const onMessage = useCallback((raw: unknown) => {
    if (parseWebToHost(raw)?.type === 'nav') cancelBack();
    receive(raw);
  }, [receive, cancelBack]);
  return { ...bridge, onMessage, back, onLoadStart: cancelBack };
}
