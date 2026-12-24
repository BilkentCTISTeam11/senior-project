import { ChevronLeft, Menu, Share2 } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { cn } from '../../lib/cn';
import { Alert } from '../../components/ui/Alert';
import { toErrorText } from '../../lib/errorText';
import { useHome } from '../../rooms/homes.api';
import { useUpdateRoom } from '../../rooms/rooms.api';
import { useRoom } from '../editor.api';
import { HiddenCapturedList } from '../CapturedObjectToolbar';
import { useEditorStore } from '../editor.store';
import { takeRoom } from '../refreshRoom';
import { sameContent } from '../savedContent';
import { Fab, FLOAT_SHADOW } from './Fab';

const itemClass =
  'flex h-11 w-full items-center gap-2.5 rounded-lg px-3 text-left text-sm text-ink-950 hover:bg-ink-100 md:h-10';
const inputClass =
  'mb-2 mt-1.5 h-10 w-full rounded-lg border border-ink-500 bg-white px-3 text-sm font-medium normal-case tracking-normal text-ink-950 focus-visible:outline focus-visible:outline-2 focus-visible:outline-emerald-600';

/** Mounted only while the disclosure is open: host-back discards an uncommitted draft. */
function RoomNameField({ roomId }: { roomId: string }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const roomQuery = useRoom(roomId);
  const update = useUpdateRoom();
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const errorId = useId();
  const committing = useRef(false);

  const commit = async () => {
    if (committing.current || draft === null || !roomQuery.data) return;
    setSaved(false);
    const name = draft.trim();
    if (!name || name.length > 80) {
      setError(t('editor.roomNameInvalid'));
      return;
    }
    setError('');
    if (name === roomQuery.data.name) {
      setDraft(null);
      return;
    }
    committing.current = true;
    try {
      const result = await update.mutateAsync({ id: roomId, input: { name } });
      // Captured id and query client survive disclosure unmount. The answer is the whole room: when another device changed its geometry the
      // editor takes that too (GENEL-15); in the cache alone it would let the next room save write the old geometry over it.
      if (sameContent(result.document, roomQuery.data.document)) qc.setQueryData(['room', roomId], result);
      else takeRoom(qc, roomId, result);
      setDraft(null);
      setSaved(true);
    } catch (error) {
      setError(toErrorText(t, error, 'editor'));
    } finally {
      committing.current = false;
    }
  };

  if (roomQuery.isPending || !roomQuery.data) return null;
  return (
    <div className="px-3">
      <label className="block pt-1.5 text-[11px] font-semibold uppercase tracking-wider text-ink-700">
        {t('editor.roomNameLabel')}
        <input
          value={draft ?? roomQuery.data.name}
          maxLength={80}
          readOnly={update.isPending}
          aria-busy={update.isPending}
          aria-invalid={Boolean(error)}
          aria-describedby={error ? errorId : undefined}
          onChange={(e) => {
            setDraft(e.target.value);
            setError('');
            setSaved(false);
          }}
          onBlur={() => void commit()}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              void commit();
            } else if (e.key === 'Escape' && (draft !== null || error)) {
              setDraft(null);
              setError('');
              e.stopPropagation();
            }
          }}
          className={inputClass}
        />
      </label>
      {error && <div id={errorId}><Alert tone="danger">{error}</Alert></div>}
      <div role="status" className="text-sm text-ink-700">{saved ? t('editor.roomNameSaved') : ''}</div>
    </div>
  );
}

/** B7: back link that goes to the project if the room's home is linked to one. */
function BackLink({ roomId, className }: { roomId: string | null; className: string }) {
  const { t } = useTranslation();
  const room = useRoom(roomId ?? undefined);
  const homeId = room.data?.homeId ?? undefined;
  // Only fetch home if we have a homeId
  const home = useHome(homeId, Boolean(homeId));
  const project = home.data?.project;

  // If there's a project, link to it
  if (project) {
    return (
      <Link to={`/projects/${project.id}`} className={className}>
        <ChevronLeft className="size-4 text-ink-500" aria-hidden />
        {project.name}
      </Link>
    );
  }
  // Otherwise, link to /rooms
  return (
    <Link to="/rooms" className={className}>
      <ChevronLeft className="size-4 text-ink-500" aria-hidden />
      {t('editor.backToRooms')}
    </Link>
  );
}

/**
 * Figma editor "TopLeft / IconButton": hamburger with the design name and the way back to My Rooms.
 * The camera actions (reset view, dollhouse, elevation) moved to the bottom-left Kamera menu.
 *
 * It holds a text field, so it is a disclosure (button + `aria-expanded` + a plain group), not an
 * ARIA menu: everything in it stays in the Tab order and Escape returns focus to the button.
 */
export function EditorMenu({ onShare, shareDisabled = false }: { onShare?: () => void; shareDisabled?: boolean }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const name = useEditorStore((s) => s.name);
  const setName = useEditorStore((s) => s.setName);
  const roomId = useEditorStore((s) => s.roomId);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      // Unmount before moving focus: host-back must discard rather than blur-commit the draft.
      flushSync(() => setOpen(false));
      trigger.current?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  return (
    <div className="relative">
      <Fab
        ref={trigger}
        data-editor-menu-trigger
        size="sm"
        label={t('editor.menu')}
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        <Menu className="size-5" aria-hidden />
      </Fab>
      {open && (
        <>
          <div className="fixed inset-0 z-10" aria-hidden onClick={() => setOpen(false)} />
          <div
            role="group"
            data-editor-menu-open
            aria-label={t('editor.menu')}
            className={cn(
              'absolute left-0 top-[52px] z-20 w-72 rounded-2xl bg-ink-50 p-2 md:top-14',
              FLOAT_SHADOW,
            )}
          >
            <label className="block px-3 pt-1.5 text-[11px] font-semibold uppercase tracking-wider text-ink-700">
              {t('editor.designName')}
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                className={inputClass}
              />
            </label>
            {roomId && <RoomNameField key={roomId} roomId={roomId} />}
            <HiddenCapturedList />
            {onShare && <button type="button" disabled={shareDisabled} className={`${itemClass} disabled:cursor-not-allowed disabled:opacity-40`} onClick={() => { setOpen(false); trigger.current?.focus(); onShare(); }}><Share2 className="size-4 text-ink-500" aria-hidden />{t('editor.share')}</button>}
            <BackLink roomId={roomId} className={itemClass} />
          </div>
        </>
      )}
    </div>
  );
}
