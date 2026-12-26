import { type ComponentType, useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { useDialogFocus } from '../../rooms/planSheetForm';
import { subscribeOpenWork } from '../conflict/openWork';
import { useEditorStore } from '../editor.store';
import { unfoldingBlockReason } from '../unfoldingGate';
import { MenuItem } from './DropdownMenu';
import { addressAgain } from './importAgain';
import type * as DialogChunk from './UnfoldingDialog';

/**
 * PRO-V2-13: the entry in the "Kamera" menu and what opens the dialog. Both are used only behind a literal
 * `import.meta.env.VITE_WALL_UNFOLDING === '1'`, so a build without the flag drops them, and with them the dialog and the drawing behind it.
 */

/** Disabled with its reason during a proposal or unfinished work. Not for a viewer or in the walkthrough. */
export function UnfoldingItem({ onOpen }: { onOpen: () => void }) {
  const { t } = useTranslation();
  const reasonId = useId();
  const available = useEditorStore((s) => !s.readOnly && s.room !== null && s.cameraMode !== 'WALKTHROUGH');
  const blocked = useSyncExternalStore(subscribeOpenWork, unfoldingBlockReason);
  if (!available) return null;
  return (
    <>
      <MenuItem disabled={blocked !== null} describedBy={blocked ? reasonId : undefined} onClick={onOpen}>
        {t('editor.unfolding.open')}
      </MenuItem>
      {blocked && (
        <p id={reasonId} className="px-3 pb-1 text-xs text-ink-600">
          {t(blocked)}
        </p>
      )}
    </>
  );
}

type DialogComponent = ComponentType<{ onClose: () => void }>;
/** Kept after the first load: the next time the dialog is there at once. */
let loaded: DialogComponent | null = null;

/** Mounted while the dialog is open. The dialog is its own chunk; until it is here, or when it cannot be loaded, a small one stands in for it. */
export function UnfoldingHost({ onClose }: { onClose: () => void }) {
  const [Dialog, setDialog] = useState<DialogComponent | null>(() => loaded);
  const [failed, setFailed] = useState(false);
  const tries = useRef<{ n: number; address: string | null }>({ n: 0, address: null });
  useEffect(() => {
    // The ternary on the literal flag lets the bundler drop the chunk of a build without it (as in `RenderEntry`).
    const load = import.meta.env.VITE_WALL_UNFOLDING === '1' ? () => import('./UnfoldingDialog') : null;
    if (Dialog || failed || !load) return;
    let alive = true;
    const { address } = tries.current;
    (address ? (import(/* @vite-ignore */ address) as Promise<typeof DialogChunk>) : load()).then(
      (module) => {
        loaded = module.UnfoldingDialog;
        if (alive) setDialog(() => module.UnfoldingDialog);
      },
      (error: unknown) => {
        if (!alive) return;
        const n = tries.current.n + 1;
        tries.current = { n, address: addressAgain(error, window.location.origin, n) };
        setFailed(true);
      },
    );
    return () => {
      alive = false;
    };
  }, [Dialog, failed]);
  return Dialog ? <Dialog onClose={onClose} /> : <Waiting failed={failed} onRetry={() => setFailed(false)} onClose={onClose} />;
}

/** It takes the focus and gives it back when it goes, so the dialog that follows takes it from the same place. */
function Waiting({ failed, onRetry, onClose }: { failed: boolean; onRetry: () => void; onClose: () => void }) {
  const { t } = useTranslation();
  const { dialogRef, headingRef } = useDialogFocus(onClose);
  return createPortal(
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-ink-950/40 p-4 outline-none" role="dialog" aria-modal="true" aria-labelledby="unfolding-waiting" tabIndex={-1} ref={dialogRef}>
      <Card className="w-full max-w-md rounded-[20px] bg-ink-50 p-5 shadow-xl">
        <h2 id="unfolding-waiting" ref={headingRef} tabIndex={-1} className="text-[17px] font-semibold outline-none">{t('editor.unfolding.title')}</h2>
        {failed ? <Alert tone="danger" className="mt-3">{t('editor.unfolding.loadFailed')}</Alert> : <p role="status" className="mt-3 text-sm text-ink-500">{t('common.loading')}</p>}
        <div className="mt-5 flex justify-end gap-2">
          <Button size="sm" variant="secondary" onClick={onClose}>{t('common.close')}</Button>
          {/* The button goes while it loads again, so the focus moves to the heading first. */}
          {failed && <Button size="sm" onClick={() => { headingRef.current?.focus(); onRetry(); }}>{t('common.retry')}</Button>}
        </div>
      </Card>
    </div>,
    document.body,
  );
}
