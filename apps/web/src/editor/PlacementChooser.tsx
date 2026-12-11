import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { cn } from '../lib/cn';
import { isTouchFirst } from '../lib/device';
import { useMediaQuery } from '../lib/useMediaQuery';
import { focusEditorMenu } from './capturedAccessibility';
import { type PlacementOption, useEditorStore } from './editor.store';
import { shellLabel } from './shellSelection';

const ARROWS: Record<string, number> = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 };

/** CV2-12c-2: "where and how" for a product with several placement modes, then the wall pick's banner. */
export function PlacementChooser() {
  const choosing = useEditorStore((s) => s.placementChoice !== null);
  // The store is global: nothing pending outlives this editor.
  useEffect(() => () => useEditorStore.getState().cancelPlacement(), []);
  const picking = useEditorStore((s) => s.placementPick !== null);
  return (
    <>
      {choosing && <ChooserDialog />}
      <WallPickBanner picking={picking} />
    </>
  );
}

/** A bottom sheet on a phone, a floating card on a wide screen; modal either way. */
function ChooserDialog() {
  const { t } = useTranslation();
  const id = useId();
  const choice = useEditorStore((s) => s.placementChoice)!;
  const dialog = useRef<HTMLDivElement>(null);
  const firstOpen = choice.options.find((o) => !o.reason) ?? choice.options[0]!;
  const [checked, setChecked] = useState(firstOpen.mode);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    dialog.current?.querySelector<HTMLElement>('[role="radio"][tabindex="0"]')?.focus();
    return () => {
      // The wall banner takes focus itself; otherwise go back, or to the editor menu when the card is gone.
      if (useEditorStore.getState().placementPick) return;
      if (previous?.isConnected && previous !== document.body) previous.focus();
      else focusEditorMenu();
    };
  }, []);
  const cancel = () => useEditorStore.getState().cancelPlacement();
  const choose = (option: PlacementOption) => {
    setChecked(option.mode);
    if (!option.reason) useEditorStore.getState().choosePlacementMode(option.mode);
  };
  const needsHost = choice.options.some((o) => o.mode === 'SURFACE' && o.reason);
  return (
    <div
      className="absolute inset-0 z-50 flex items-end justify-center bg-ink-950/40 md:items-center md:p-4"
      onClick={(event) => {
        if (event.target === event.currentTarget) cancel();
      }}
    >
      <div
        ref={dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${id}-title`}
        aria-describedby={`${id}-name`}
        data-testid="placement-chooser"
        className="max-h-full w-full overflow-y-auto rounded-t-2xl bg-white p-4 pb-[max(1rem,env(safe-area-inset-bottom))] shadow-xl md:max-w-sm md:rounded-2xl"
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.key === 'Escape') cancel();
          if (event.key === 'Tab') {
            const buttons = [...dialog.current!.querySelectorAll<HTMLElement>('button:not([tabindex="-1"])')];
            const first = buttons[0];
            const last = buttons[buttons.length - 1];
            if (event.shiftKey && document.activeElement === first) {
              event.preventDefault();
              last?.focus();
            } else if (!event.shiftKey && document.activeElement === last) {
              event.preventDefault();
              first?.focus();
            }
          }
        }}
      >
        <h2 id={`${id}-title`} className="font-semibold text-ink-950">
          {t('editor.place.title')}
        </h2>
        <p id={`${id}-name`} className="mt-1 truncate text-sm text-ink-600">
          {choice.product.name}
        </p>
        <div role="radiogroup" aria-labelledby={`${id}-title`} className="my-3 flex flex-col gap-2">
          {choice.options.map((option, index) => (
            <button
              key={option.mode}
              type="button"
              role="radio"
              aria-checked={option.reason ? undefined : checked === option.mode}
              // aria-disabled, not disabled: the option stays reachable and says why.
              aria-disabled={option.reason ? true : undefined}
              aria-describedby={`${id}-${option.mode}`}
              aria-labelledby={`${id}-${option.mode}-label`}
              tabIndex={checked === option.mode ? 0 : -1}
              data-testid={`placement-mode-${option.mode}`}
              onClick={() => choose(option)}
              onKeyDown={(event) => {
                const step = ARROWS[event.key];
                if (!step) return;
                event.preventDefault();
                const next = (index + step + choice.options.length) % choice.options.length;
                setChecked(choice.options[next]!.mode);
                dialog.current?.querySelectorAll<HTMLElement>('[role="radio"]')[next]?.focus();
              }}
              className={cn(
                'flex min-h-14 w-full flex-col items-start justify-center rounded-xl border px-4 py-2 text-left',
                checked === option.mode ? 'border-emerald-500 ring-1 ring-emerald-500' : 'border-ink-200',
                option.reason ? 'cursor-not-allowed bg-ink-50' : 'hover:bg-ink-100',
              )}
            >
              <span id={`${id}-${option.mode}-label`} className={cn('text-sm font-semibold', option.reason ? 'text-ink-500' : 'text-ink-950')}>
                {t(`editor.place.mode.${option.mode}`)}
              </span>
              <span id={`${id}-${option.mode}`} className={cn('text-xs', option.reason ? 'text-warning-600' : 'text-ink-600')}>
                {t(option.reason ?? `editor.place.hint.${option.mode}`)}
              </span>
            </button>
          ))}
        </div>
        <div className="flex flex-wrap justify-end gap-2">
          {needsHost && (
            <button
              type="button"
              data-testid="placement-add-host"
              className="min-h-11 rounded-lg border border-ink-200 px-3 text-sm font-medium text-ink-950 hover:bg-ink-100"
              onClick={() => {
                cancel();
                useEditorStore.getState().openCatalog();
              }}
            >
              {t('editor.place.addHost')}
            </button>
          )}
          <button
            type="button"
            data-testid="placement-cancel"
            className="min-h-11 rounded-lg px-4 text-sm font-medium text-ink-700 hover:bg-ink-100"
            onClick={cancel}
          >
            {t('common.cancel')}
          </button>
        </div>
      </div>
    </div>
  );
}

/** The wall pick: its status region stays mounted so the prompt is announced; arrows cycle, Enter places, Escape cancels. */
function WallPickBanner({ picking }: { picking: boolean }) {
  const { t } = useTranslation();
  const narrow = useMediaQuery('(max-width: 767px)');
  const touchPointer = useMediaQuery('(hover: none), (pointer: coarse)');
  const touch = narrow || touchPointer || isTouchFirst();
  const pick = useEditorStore((s) => s.placementPick);
  const wallName = useEditorStore((s) => (s.placementPick ? shellLabel(t, s.room, { kind: 'wall', index: s.placementPick.active }) : ''));
  const place = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!picking) return;
    place.current?.focus();
    const keydown = (event: KeyboardEvent) => {
      const state = useEditorStore.getState();
      const target = event.target instanceof Element ? event.target : null;
      if (!state.placementPick || target?.closest('input, textarea, select, [contenteditable="true"]')) return;
      const step = ARROWS[event.key];
      // Enter on a button activates that button.
      if (event.key === 'Enter' && target?.closest('button, a, [role="radio"]')) return;
      if (event.key !== 'Escape' && event.key !== 'Enter' && !step) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.key === 'Escape') state.cancelPlacement();
      else if (event.key === 'Enter') state.placeOnPickedWall();
      else state.cyclePlacementWall(step!);
    };
    window.addEventListener('keydown', keydown);
    return () => {
      window.removeEventListener('keydown', keydown);
      // Placed, cancelled or taken over: the banner's buttons are gone. Whatever took over keeps the focus it set.
      if (!document.activeElement || document.activeElement === document.body) focusEditorMenu();
    };
  }, [picking]);
  const button = 'min-h-11 rounded-lg px-3 py-2 focus-visible:outline focus-visible:outline-2';
  return (
    <div
      className={
        pick
          ? 'absolute left-3 right-[var(--tool-rail-clearance)] top-20 z-20 rounded-xl bg-ink-950/90 p-3 text-sm text-white md:inset-x-3 md:mx-auto md:max-w-lg'
          : 'sr-only'
      }
      data-testid="placement-wall-picker"
    >
      <div role="status">
        {pick && <p>{t(touch ? 'editor.place.wallTouchPrompt' : 'editor.place.wallPrompt')}</p>}
        {pick?.reason && (
          <p className="mt-1 inline-block rounded-md bg-white px-2 py-1 text-xs font-medium text-ink-950" data-testid="placement-wall-reason">
            {t(pick.reason)}
          </p>
        )}
      </div>
      {pick && (
        <>
          <div className="mt-2 flex flex-col gap-2">
            <div className="flex items-center gap-2">
              <button type="button" className={cn(button, 'min-w-11 bg-white text-ink-950')} aria-label={t('editor.place.previousWall')} onClick={() => useEditorStore.getState().cyclePlacementWall(-1)}>
                <span aria-hidden="true">‹</span>
              </button>
              <span className="min-w-0 flex-1 truncate text-center" aria-live="polite" data-testid="placement-wall-name">
                {wallName}
              </span>
              <button type="button" className={cn(button, 'min-w-11 bg-white text-ink-950')} aria-label={t('editor.place.nextWall')} onClick={() => useEditorStore.getState().cyclePlacementWall(1)}>
                <span aria-hidden="true">›</span>
              </button>
            </div>
            <div className="flex gap-2">
              <button ref={place} type="button" data-testid="placement-wall-place" className={cn(button, 'flex-1 bg-white text-ink-950')} onClick={() => useEditorStore.getState().placeOnPickedWall()}>
                {t('editor.surface.place')}
              </button>
              <button type="button" data-testid="placement-wall-cancel" className={cn(button, 'flex-1 border border-white/60 text-white')} onClick={() => useEditorStore.getState().cancelPlacement()}>
                {t('common.cancel')}
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
