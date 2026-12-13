import { quotaParams } from '@keyif/api-client';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router';
import { isApiError } from '../api/client';
import { Alert } from '../components/ui/Alert';
import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { Field } from '../components/ui/Field';
import { COMPOSE_PARAM_MAX } from '@keyif/scene-schema';
import { placementSearch } from '../editor/usePlaceProduct';
import { toErrorText } from '../lib/errorText';
import { useCreateDesign, useDesigns } from './rooms.api';

/** MOD-3a §2.3: the `compose` draft of a configurator hand-off, kept only when it is within the length cap (the editor validates it in 3b). */
export function composeSearch(value: unknown, place: string): string {
  if (!place || typeof value !== 'string' || value.length === 0 || value.length > COMPOSE_PARAM_MAX) return '';
  return `${place.includes('?') ? '&' : '?'}compose=${encodeURIComponent(value)}`;
}

/**
 * Opens a room in the editor: its latest design (carrying the `place` intent), or, when it has none, asks for a
 * design name, creates it and goes there. `ready` is false until the designs have loaded: an unloaded or failed list
 * must never be read as "no designs", so `open` does nothing until then (disable the trigger with `aria-disabled`). QUOTA_EXCEEDED sends the user to /plans. Render `dialog` once.
 */
export function useOpenRoom(): { open: (room: { id: string; name: string }) => void; dialog: ReactNode; ready: boolean } {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const location = useLocation();
  const place = placementSearch(new URLSearchParams(location.search).get('place') ?? (location.state as { placeProductId?: string } | null)?.placeProductId);
  const editorSearch = place + composeSearch(new URLSearchParams(location.search).get('compose'), place);
  const designs = useDesigns();
  const createDesign = useCreateDesign();
  const [pending, setPending] = useState<{ roomId: string; name: string } | null>(null);
  const [error, setError] = useState<unknown>();

  const ready = designs.isSuccess;
  const trigger = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!pending && trigger.current) {
      trigger.current.focus();
      trigger.current = null;
    }
  }, [pending]);

  const open = (room: { id: string; name: string }) => {
    if (!ready) return;
    const latest = (designs.data ?? [])
      .filter((design) => design.roomId === room.id)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
    if (latest) navigate(`/editor/${latest.id}${editorSearch}`);
    else {
      setError(undefined);
      trigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setPending({ roomId: room.id, name: room.name });
    }
  };

  const submit = async () => {
    if (!pending) return;
    setError(undefined);
    try {
      const created = await createDesign.mutateAsync({ roomId: pending.roomId, name: pending.name.trim() });
      navigate(`/editor/${created.id}${editorSearch}`);
    } catch (e) {
      if (isApiError(e) && e.code === 'QUOTA_EXCEEDED') navigate('/plans', { state: quotaParams(e.details) });
      else setError(e);
    }
  };

  const dialog = pending ? (
    <div
      className="fixed inset-0 z-40 flex items-center justify-center bg-ink-950/40 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="open-room-dialog-title"
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          setPending(null);
        }
      }}
    >
      <Card className="w-full max-w-md rounded-[20px] bg-ink-50 p-5 shadow-xl">
        <h2 id="open-room-dialog-title" className="text-[17px] font-semibold">
          {t('rooms.dialogs.newDesign.title')}
        </h2>
        <Field
          className="mt-4"
          autoFocus
          label={t('rooms.dialogs.name')}
          value={pending.name}
          maxLength={80}
          onChange={(event) => setPending({ ...pending, name: event.target.value })}
        />
        {Boolean(error) && <Alert tone="danger" className="mt-3">{toErrorText(t, error)}</Alert>}
        <div className="mt-5 flex justify-end gap-2">
          <Button size="sm" variant="secondary" onClick={() => setPending(null)}>
            {t('common.cancel')}
          </Button>
          <Button size="sm" loading={createDesign.isPending} disabled={!pending.name.trim()} onClick={() => void submit()}>
            {t('common.save')}
          </Button>
        </div>
      </Card>
    </div>
  ) : null;

  return { open, dialog, ready };
}
