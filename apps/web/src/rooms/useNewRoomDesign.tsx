import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router';
import { isApiError } from '../api/client';
import { usePrincipal } from '../auth/auth.store';
import { SaveErrorAlert } from '../components/SaveErrorAlert';
import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { PageHeader } from '../components/ui/PageHeader';
import { newRoomSearch } from '../editor/usePlaceProduct';
import { useCreateDesign } from './rooms.api';

interface SavedRoom { id: string; name: string }

/**
 * GENEL-02: the second half of creating a room, its design, which can fail after the room is saved (a full design quota).
 * The page then renders `retry` instead of its form: it says the room is saved and creates only the design, so no second
 * room is made. The saved room lives in this history entry's state: the back button returns to the same choice, while a
 * new visit starts with the form. `onRoomGone`: the room was deleted meanwhile, the form is back and shows the error.
 */
export function useNewRoomDesign({ title, onRoomGone }: { title: string; onRoomGone: (error: unknown) => void }): {
  openDesign: (room: SavedRoom) => Promise<void>;
  /** Also true from the moment the design is there until the editor takes the place of this page: its code may still be loading. */
  pending: boolean;
  retry: ReactNode;
} {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const location = useLocation();
  const userId = usePrincipal()?.id ?? null;
  const createDesign = useCreateDesign();
  const [saved, setSaved] = useState<SavedRoom | null>(() => {
    const kept = (location.state as { savedRoom?: SavedRoom & { userId: string | null } } | null)?.savedRoom;
    return kept && kept.userId === userId ? { id: kept.id, name: kept.name } : null;
  });
  const [error, setError] = useState<unknown>();
  const [opening, setOpening] = useState(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  // The form has gone: focus lands on what happened. The alert below scrolls by itself, so the focus must not.
  const heading = useRef<HTMLHeadingElement>(null);
  const shown = saved !== null;
  useEffect(() => { if (shown) heading.current?.focus({ preventScroll: true }); }, [shown]);

  const keep = (room: SavedRoom | null) => {
    if (!mounted.current) return; // the person has left; their new page's history entry is not ours to write
    setSaved(room);
    navigate({ pathname: location.pathname, search: location.search }, {
      replace: true,
      state: { ...(location.state as object | null), savedRoom: room ? { id: room.id, name: room.name, userId } : undefined },
    });
  };

  const openDesign = async (room: SavedRoom) => {
    setError(undefined);
    try {
      const design = await createDesign.mutateAsync({ roomId: room.id, name: room.name });
      setOpening(true);
      const search = new URLSearchParams(location.search);
      // CV2-16c2: a room created here opens with its default ceiling spots (`newRoom=1`).
      // From the retry screen the entry is replaced: going back must not offer the design again.
      navigate(`/editor/${design.id}${newRoomSearch(search.get('place'), search.get('compose'))}`, { replace: saved !== null });
    } catch (value) {
      if (isApiError(value) && value.statusCode === 404) {
        keep(null);
        onRoomGone(value);
        return;
      }
      setError(value);
      keep(room);
    }
  };

  const retry = saved && (
    <section className="mx-auto max-w-4xl pb-4">
      <PageHeader title={title} back="/rooms/new" />
      <Card className="p-5">
        <h2 ref={heading} tabIndex={-1} className="text-[17px] font-semibold outline-none">{t('rooms.saved.title', { name: saved.name })}</h2>
        <p className="mt-2 text-sm text-ink-700">{t('rooms.saved.body')}</p>
        {Boolean(error) && <SaveErrorAlert error={error} className="mt-4" />}
        <Button className="mt-5" loading={createDesign.isPending || opening} onClick={() => void openDesign(saved)}>{t('rooms.saved.createDesign')}</Button>
      </Card>
    </section>
  );
  return { openDesign, pending: createDesign.isPending || opening, retry };
}
