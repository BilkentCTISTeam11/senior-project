import { useEffect, useId, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import {
  captureKeyLabel,
  captureParentKey,
  retypeCandidates,
  retypeCapturedObject,
  searchCaptureKeys,
  toCaptureKey,
  type CapturedObject,
} from '@keyif/scene-schema';
import { useEditorStore } from './editor.store';
import { useRoom } from './editor.api';
import { useRetypeCapturedObject } from './useRetypeCapturedObject';

const buildingParts = [
  'structure.wall',
  'structure.half_wall',
  'structure.column',
  'structure.bulkhead',
  'structure.beam',
  'structure.stairs',
  'structure.step',
  'utilities.duct_box',
];
const rowClass =
  'min-h-11 rounded-lg border border-ink-200 aria-pressed:border-emerald-600 aria-pressed:bg-emerald-50 px-3 py-2 text-left text-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-emerald-600 disabled:opacity-50';

export function CapturedRetypeSheet({
  object,
  onClose,
  trigger,
}: {
  object: CapturedObject;
  onClose: () => void;
  trigger: RefObject<HTMLButtonElement | null>;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language.startsWith('tr') ? 'tr' : 'en';
  const roomId = useEditorStore((s) => s.roomId)!;
  const room = useRoom(roomId);
  const mutation = useRetypeCapturedObject(roomId);
  const [category, setCategory] = useState(object.category);
  const [query, setQuery] = useState('');
  const [confirming, setConfirming] = useState(false);
  const dialog = useRef<HTMLDivElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const descriptionId = useId();
  const confirmationTitleId = useId();
  const pending = mutation.isPending;
  const current = toCaptureKey(object.category, undefined, object.rawCategory);
  // Use the same pure rule as the server, including the MANUAL/DETECTOR anchor restriction.
  const pickable = (key: string) => {
    try {
      retypeCapturedObject(object, key);
      return true;
    } catch {
      return false;
    }
  };
  const suggestions = retypeCandidates(current, locale).filter(pickable).slice(0, 8);
  const parent = captureParentKey(current);
  if (parent && pickable(parent) && !suggestions.includes(parent)) suggestions.push(parent);
  const search = query.trim() ? searchCaptureKeys(query, locale).filter(pickable).slice(0, 20) : [];
  useEffect(() => {
    const opener = trigger.current;
    dialog.current?.focus();
    return () => {
      if (opener?.isConnected) opener.focus();
    };
  }, [trigger]);
  useEffect(() => {
    if (confirming) cancel.current?.focus();
  }, [confirming]);
  const options = (keys: string[]) =>
    keys.map((key) => (
      <button
        type="button"
        key={key}
        data-capture-key={key}
        className={rowClass}
        aria-pressed={category === key}
        disabled={pending}
        onClick={() => setCategory(key)}
      >
        {captureKeyLabel(key, locale)}
      </button>
    ));
  const close = () => {
    if (!pending) onClose();
  };
  const dialogProps = {
    ref: dialog,
    tabIndex: -1,
    'data-editor-sheet': true,
    'aria-modal': true as const,
    className:
      'flex max-h-[80dvh] w-full max-w-md flex-col gap-3 rounded-xl bg-white p-4 outline-none',
    onKeyDown: (e: KeyboardEvent<HTMLDivElement>) => {
      e.stopPropagation();
      if (e.key === 'Escape') {
        e.preventDefault();
        close();
      }
      if (e.key === 'Tab') {
        const focusable = Array.from(
          dialog.current?.querySelectorAll<HTMLElement>(
            'button:not(:disabled), input:not(:disabled)',
          ) ?? [],
        );
        const first = focusable[0];
        const last = focusable.at(-1);
        if (
          e.shiftKey &&
          (document.activeElement === first || document.activeElement === dialog.current)
        ) {
          e.preventDefault();
          last?.focus();
        } else if (
          !e.shiftKey &&
          (document.activeElement === last || document.activeElement === dialog.current)
        ) {
          e.preventDefault();
          first?.focus();
        }
      }
    },
  };
  const actions = (confirm: boolean) => (
    <div className="flex gap-2">
      <button ref={cancel} type="button" className={rowClass} disabled={pending} onClick={close}>
        {t('common.cancel')}
      </button>
      <button
        type="button"
        className={rowClass}
        disabled={pending || category === object.category || room.data?.designCount === undefined}
        onClick={() => {
          if (!confirm) {
            setConfirming(true);
            return;
          }
          mutation.mutate({ objectId: object.id, category }, { onSuccess: onClose });
        }}
      >
        {t('editor.retype.change')}
      </button>
    </div>
  );
  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-ink-950/40 p-3 md:items-center"
      onPointerDown={(e) => e.stopPropagation()}
    >
      {confirming ? (
        <div
          {...dialogProps}
          key="confirmation"
          role="alertdialog"
          aria-labelledby={confirmationTitleId}
          aria-describedby={descriptionId}
        >
          <h2 id={confirmationTitleId} className="text-lg font-semibold">
            {t('editor.retype.changeType')}
          </h2>
          <p id={descriptionId}>
            {t('editor.retype.affectsDesigns', { count: room.data?.designCount })}
          </p>
          {actions(true)}
        </div>
      ) : (
        <div {...dialogProps} key="picker" role="dialog" aria-labelledby={titleId}>
          <h2 id={titleId} className="text-lg font-semibold">
            {t('editor.retype.changeType')}
          </h2>
          <div className="flex min-h-0 flex-col gap-2 overflow-y-auto">
            <button
              type="button"
              className={rowClass}
              aria-pressed={category === object.category}
              disabled={pending}
              onClick={() => setCategory(object.category)}
            >
              {captureKeyLabel(current, locale)}
            </button>
            <h3 className="font-semibold">{t('editor.retype.suggestions')}</h3>
            {options(suggestions)}
            <h3 className="font-semibold">{t('editor.retype.buildingParts')}</h3>
            {options(buildingParts.filter((key) => pickable(key) && !suggestions.includes(key)))}
            <label htmlFor={`${titleId}-search`}>{t('editor.retype.search')}</label>
            <input
              id={`${titleId}-search`}
              className={rowClass}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              disabled={pending}
            />
            {options(search)}
          </div>
          {actions(false)}
        </div>
      )}
    </div>,
    document.body,
  );
}
