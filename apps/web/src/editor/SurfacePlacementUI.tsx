import { Button } from '../components/ui/Button';
import { modularCopy } from '../configurator/modularCopy';
import { cn } from '../lib/cn';
import { isTouchFirst } from '../lib/device';
import { useMediaQuery } from '../lib/useMediaQuery';
import { type ReactNode, useEffect, useId, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { configureRefusal, type SurfaceCandidate, useEditorStore } from './editor.store';
import { selectRecessCutouts } from './recessSelectors';
import { shellLabel } from './shellSelection';
import { useRecessRenderRefused } from './three/recessRenderIssues';
import { removalPlan } from './runs';
import { useGroupAccess } from './useGroupAccess';

/** Shared notice and keyboard/touch affordances. Confirmation stays inside the WebView. */
export function SurfacePlacementUI() {
  const { t } = useTranslation();
  // Touch devices and narrow windows (a phone-sized browser has no keyboard to hint at) get the touch copy; both follow
  // window resizes.
  const narrow = useMediaQuery('(max-width: 767px)');
  const touchPointer = useMediaQuery('(hover: none), (pointer: coarse)');
  const touch = narrow || touchPointer || isTouchFirst();
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      const state = useEditorStore.getState();
      if (
        !state.surfacePick ||
        (event.target instanceof Element &&
          event.target.closest('input, textarea, select, [contenteditable="true"]'))
      )
        return;
      if (
        !['Escape', 'Enter', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)
      )
        return;
      if (
        event.key === 'Enter' &&
        event.target instanceof Element &&
        event.target.closest('button, a, [role="radio"]')
      )
        return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.key === 'Escape') state.cancelSurfacePick();
      else if (event.key === 'Enter') state.placeSurface();
      else state.cycleSurfaceHost(event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 1);
    };
    window.addEventListener('keydown', keydown);
    return () => window.removeEventListener('keydown', keydown);
  }, []);
  const pick = useEditorStore((s) => s.surfacePick);
  const hostName = useEditorStore((s) => {
    const host = s.scene?.items.find(
      (item) => item.id === s.surfacePick?.spots[s.surfacePick.index]?.hostId,
    );
    return host ? s.products[host.productId]?.name : '';
  });
  // CV3-09s §3.7: which level of a storage host the current spot is: "Bölüm 2 · Raf 3", or "Üst yüzey" beside its shelves.
  const spot = pick?.spots[pick.index];
  const levelLabel = spot ? surfaceLevelLabel(t, spot, pick!.spots) : null;
  const target = useEditorStore((s) => s.deleteTarget);
  const openingTarget = useEditorStore((s) => s.openingDeleteTarget);
  // CV2-09b2: a saved scene with more than four openings on one host draws exactly the first four (decided in the
  // engine); say so, never imply all of them are visible.
  const overflow = useEditorStore((s) => {
    for (const entry of selectRecessCutouts(s).values()) if (entry.overflow) return true;
    return false;
  });
  // A host whose model cannot be cut is drawn as its placeholder: say so for as long as that lasts.
  const renderRefused = useRecessRenderRefused();
  // S1-02 §3: stays mounted in presentation mode (it owns the delete dialogs, closed on entry); its visible notes hide.
  const presenting = useEditorStore((s) => s.presenting);
  // 60-A (B2): above a small phone sheet the hints ride on it with the bottom row (`--editor-sheet-h`, 0 on md+).
  const sheetLifted = useEditorStore((s) => s.sheet !== null && s.sheetSnap === 'small');
  return (
    <>
      {renderRefused && !presenting && (
        <p
          role="status"
          data-testid="recess-render-refused"
          className={cn(
            'pointer-events-none absolute inset-x-3 z-10 mx-auto max-w-sm rounded-lg bg-ink-950/90 p-2 text-center text-xs text-white',
            sheetLifted ? 'bottom-[calc(var(--editor-sheet-h,0px)+7rem)] md:bottom-32' : 'bottom-32',
          )}
        >
          {t('editor.recess.renderUnsupported')}
        </p>
      )}
      {overflow && !presenting && (
        <p
          role="status"
          data-testid="recess-overflow"
          className={cn(
            'pointer-events-none absolute inset-x-3 z-10 mx-auto max-w-sm rounded-lg bg-ink-950/90 p-2 text-center text-xs text-white',
            sheetLifted ? 'bottom-[calc(var(--editor-sheet-h,0px)+5rem)] md:bottom-24' : 'bottom-24',
          )}
        >
          {t('editor.recess.overflowLimit')}
        </p>
      )}
      <div
        className={
          // On a phone the tool rail runs down the right edge from the same height: the banner stops short of it.
          pick
            ? 'absolute left-3 right-[var(--tool-rail-clearance)] top-20 z-20 rounded-xl bg-ink-950/90 p-3 text-sm text-white md:inset-x-3 md:mx-auto md:max-w-lg'
            : 'sr-only'
        }
        data-testid="surface-picker"
        role="status"
        aria-live="polite"
      >
        <p>
          {pick
            ? t(
                pick.hint ??
                  pick.reason ??
                  (touch ? 'editor.surface.touchPrompt' : 'editor.surface.prompt'),
              )
            : ''}
        </p>
        {pick && (
          <div className="mt-2 flex flex-col gap-2">
            <div className="flex items-center gap-2">
              <button
                className="min-h-11 min-w-11 rounded-lg bg-white px-3 py-2 text-ink-950 focus-visible:outline focus-visible:outline-2"
                type="button"
                aria-label={t('editor.surface.previous')}
                onClick={() => useEditorStore.getState().cycleSurfaceHost(-1)}
              >
                <span aria-hidden="true">‹</span>
              </button>
              <span className="flex min-w-0 flex-1 flex-col text-center leading-tight" data-testid="surface-pick-label">
                <span className="truncate" title={hostName}>
                  {hostName}
                  {levelLabel ? '' : ` · ${pick.index + 1} / ${pick.spots.length}`}
                </span>
                {levelLabel && (
                  <span className="text-xs text-white/80">
                    {levelLabel} · {pick.index + 1} / {pick.spots.length}
                  </span>
                )}
              </span>
              <button
                className="min-h-11 min-w-11 rounded-lg bg-white px-3 py-2 text-ink-950 focus-visible:outline focus-visible:outline-2"
                type="button"
                aria-label={t('editor.surface.next')}
                onClick={() => useEditorStore.getState().cycleSurfaceHost(1)}
              >
                <span aria-hidden="true">›</span>
              </button>
            </div>
            <div className="flex gap-2">
              <button
                className="min-h-11 flex-1 rounded-lg bg-white px-3 py-2 text-ink-950 focus-visible:outline focus-visible:outline-2 disabled:opacity-50"
                type="button"
                disabled={!pick.preview || !!pick.reason}
                onClick={() => useEditorStore.getState().placeSurface()}
              >
                {t('editor.surface.place')}
              </button>
              <button
                className="min-h-11 flex-1 rounded-lg border border-white/60 px-3 py-2 text-white focus-visible:outline focus-visible:outline-2"
                type="button"
                data-testid="surface-cancel"
                onClick={() => useEditorStore.getState().cancelSurfacePick()}
              >
                {t('common.cancel')}
              </button>
            </div>
          </div>
        )}
      </div>
      {target && <DeleteSurfaceConfirm key={target} target={target} />}
      {openingTarget && <DeleteOpeningConfirm key={openingTarget} target={openingTarget} />}
    </>
  );
}

/** CV3-09s §3.7: the level of a spot on a storage host ("Bölüm 2 · Raf 3", or "Üst yüzey" when the host lists shelves too); null otherwise. */
export function surfaceLevelLabel(
  t: (key: string, values?: Record<string, unknown>) => string,
  spot: SurfaceCandidate,
  spots: readonly SurfaceCandidate[],
): string | null {
  if (spot.shelf && spot.cell) return t('editor.surface.shelfLevel', { bay: spot.cell.bay, shelf: spot.level ?? spot.shelf.cell + 1 });
  return spots.some((other) => other.hostId === spot.hostId && other.shelf) ? t('editor.surface.topLevel') : null;
}

/**
 * MOD-3 §3.2: deleting a group member offers two choices, "Modülü çıkar" (the neighbours re-chain; refused for the last
 * module or a group that cannot be configured) and "Kanepeyi sil" (every member). The surface guests each choice takes are
 * counted the way the single-item confirmation counts them.
 */
function DeleteGroupConfirm({ target }: { target: string }) {
  const { t } = useTranslation();
  const access = useGroupAccess(target);
  const moduleGuests = useEditorStore((s) => (s.scene ? [...removalPlan(s.scene, target).removed].filter((id) => id !== target).length : 0));
  const scene = useEditorStore((s) => s.scene);
  const groupGuests = (() => {
    if (!scene || !access) return 0;
    const members = new Set(access.comp.modules.map((m) => m.itemId));
    const gone = new Set<string>();
    for (const id of members) for (const removed of removalPlan(scene, id).removed) if (!members.has(removed)) gone.add(removed);
    return gone.size;
  })();
  const enabled = useEditorStore((s) => s.modularEnabled);
  const cancel = () => useEditorStore.getState().cancelRemoveItem();
  if (!access) return null;
  // MOD-9c: a storage group reads "Raf sistemini sil" and its own body text.
  const copy = modularCopy(access.entry?.kind);
  const lastModule = access.comp.modules.length <= 1;
  const refusal = configureRefusal(access, enabled);
  const canRemoveModule = refusal === null && !lastModule;
  const moduleHint = !canRemoveModule ? t(refusal ?? copy('editor.modular.lastModule')) : null;
  const body = [
    t(copy('editor.modular.deleteBody')),
    moduleGuests > 0 ? t('editor.modular.deleteModuleGuests', { count: moduleGuests }) : '',
    groupGuests > 0 ? t(copy('editor.modular.deleteGroupGuests'), { count: groupGuests }) : '',
    moduleHint ?? '',
  ].filter(Boolean).join(' ');
  return (
    <ConfirmDeleteDialog
      title={t(copy('editor.modular.deleteTitle'))}
      body={body}
      onCancel={cancel}
      onConfirm={cancel}
      actions={
        <>
          <Button
            variant="secondary"
            data-testid="remove-module"
            disabled={!canRemoveModule}
            onClick={() => {
              // `removeItem` of a member is `removeModuleFromComposition` (a refusal raises its own notice).
              useEditorStore.getState().removeItem(target);
              cancel();
            }}
          >
            {t('editor.modular.removeModule')}
          </Button>
          <Button
            variant="danger"
            data-testid="remove-group"
            onClick={() => {
              useEditorStore.getState().removeComposition(access.comp.id);
              cancel();
            }}
          >
            {t(copy('editor.modular.removeGroup'))}
          </Button>
        </>
      }
    />
  );
}

function DeleteSurfaceConfirm({ target }: { target: string }) {
  const isMember = useGroupAccess(target) !== null;
  return isMember ? <DeleteGroupConfirm target={target} /> : <DeleteItemConfirm target={target} />;
}

function DeleteItemConfirm({ target }: { target: string }) {
  const { t } = useTranslation();
  // CV3-03c review m5: everything the delete takes (guests on it or built into it) and whether a kitchen run goes too.
  const count = useEditorStore((s) => (s.scene ? [...removalPlan(s.scene, target).removed].filter((id) => id !== target).length : 0));
  const runGoes = useEditorStore((s) => (s.scene ? removalPlan(s.scene, target).runsRemoved.length > 0 : false));
  const body = [
    count > 0 ? t('editor.surface.deleteGuests', { count }) : '',
    runGoes ? t('editor.run.deleteRun') : '',
  ].filter(Boolean).join(' ');
  return (
    <ConfirmDeleteDialog
      title={t('editor.surface.deleteTitle')}
      body={body}
      onCancel={() => useEditorStore.getState().cancelRemoveItem()}
      onConfirm={() => useEditorStore.getState().confirmRemoveItem()}
    />
  );
}

/** 58-C: the same confirmation before a door or window is removed from the room (toolbar "Sil" or Delete). */
function DeleteOpeningConfirm({ target }: { target: string }) {
  const { t } = useTranslation();
  const name = useEditorStore((s) => shellLabel(t, s.room, { kind: 'opening', id: target }));
  return (
    <ConfirmDeleteDialog
      title={t('editor.shell.deleteTitle', { name })}
      body={t('editor.shell.deleteBody')}
      onCancel={() => useEditorStore.getState().cancelRemoveOpening()}
      onConfirm={() => useEditorStore.getState().confirmRemoveOpening()}
    />
  );
}

/** A small modal delete confirmation: focus starts on Cancel, Tab stays inside, Esc cancels, focus returns after. */
function ConfirmDeleteDialog({
  title,
  body,
  onCancel,
  onConfirm,
  actions,
}: {
  title: string;
  body: string;
  onCancel: () => void;
  onConfirm: () => void;
  /** Replaces the delete button (a dialog with more than one way to go on). */
  actions?: ReactNode;
}) {
  const { t } = useTranslation();
  const id = useId();
  const dialog = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    dialog.current?.querySelector('button')?.focus();
    return () => previous?.focus();
  }, []);
  return (
    <div className="absolute inset-0 z-50 flex items-center justify-center bg-ink-950/40 p-4">
      <div
        ref={dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby={id}
        aria-describedby={`${id}-desc`}
        className="w-full max-w-sm rounded-xl bg-white p-5 shadow-xl"
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Escape') onCancel();
          if (e.key === 'Tab') {
            const buttons = [...dialog.current!.querySelectorAll('button')].filter((b) => !b.disabled);
            const first = buttons[0];
            const last = buttons[buttons.length - 1];
            if (e.shiftKey && document.activeElement === first) {
              e.preventDefault();
              last?.focus();
            } else if (!e.shiftKey && document.activeElement === last) {
              e.preventDefault();
              first?.focus();
            }
          }
        }}
      >
        <h2 id={id} className="font-semibold">
          {title}
        </h2>
        <p id={`${id}-desc`} className="my-4 text-sm">
          {body}
        </p>
        <div className="flex flex-wrap justify-end gap-3">
          <Button variant="secondary" onClick={onCancel}>
            {t('common.cancel')}
          </Button>
          {actions ?? (
            <Button variant="danger" onClick={onConfirm}>
              {t('common.delete')}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
