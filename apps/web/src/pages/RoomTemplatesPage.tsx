import { quotaParams } from '@keyif/api-client';
import { DoorOpen, LayoutTemplate, X } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { roomTemplateName } from '../lib/localNames';
import { useNavigate, useSearchParams } from 'react-router';
import { newRoomSearch } from '../editor/usePlaceProduct';
import { isApiError } from '../api/client';
import { Alert } from '../components/ui/Alert';
import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { Field } from '../components/ui/Field';
import { PageHeader } from '../components/ui/PageHeader';
import { FloorPlanSvg } from '../rooms/FloorPlanSvg';
import { toErrorText } from '../lib/errorText';
import {
  type RoomView,
  useCreateDesign,
  useCreateFromTemplate,
  useTemplates,
} from '../rooms/rooms.api';

/** Screen 09 — Room templates [FR-ROOM-05 · UC-15]: flat plan cards, name + area + openings. */
export function RoomTemplatesPage() {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const [search] = useSearchParams();
  const templates = useTemplates();
  const createRoom = useCreateFromTemplate();
  const createDesign = useCreateDesign();
  const [selected, setSelected] = useState<RoomView | null>(null);
  const [name, setName] = useState('');
  const [error, setError] = useState<unknown>();

  const choose = (template: RoomView) => {
    setSelected(template);
    setName(roomTemplateName(t, template));
    setError(undefined);
  };

  const create = async () => {
    if (!selected?.templateKey || !name.trim()) return;
    setError(undefined);
    try {
      const room = await createRoom.mutateAsync({
        templateKey: selected.templateKey,
        name: name.trim(),
      });
      const design = await createDesign.mutateAsync({ roomId: room.id, name: room.name });
      // CV2-16c2: a room created here opens with its default ceiling spots (`newRoom=1`).
      navigate(`/editor/${design.id}${newRoomSearch(search.get('place'), search.get('compose'))}`);
    } catch (value) {
      if (isApiError(value) && value.code === 'QUOTA_EXCEEDED') {
        navigate('/plans', { state: quotaParams(value.details) });
        return;
      }
      setError(value);
    }
  };

  return (
    <section>
      <PageHeader title={t('rooms.templates.title')} back="/rooms/new" />
      {templates.isPending && <p className="text-ink-500">{t('common.loading')}</p>}
      {templates.isError && <Alert tone="danger">{t('common.error')}</Alert>}
      {templates.data?.length === 0 && (
        <Card className="flex flex-col items-center p-10 text-center">
          <LayoutTemplate className="size-8 text-ink-300" aria-hidden />
          <p className="mt-3 text-ink-500">{t('rooms.templates.empty')}</p>
        </Card>
      )}
      <div className="grid grid-cols-1 gap-x-4 gap-y-6 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
        {templates.data?.map((template) => {
          const doors = template.document.openings.filter((o) => o.type === 'DOOR').length;
          const windows = template.document.openings.filter((o) => o.type === 'WINDOW').length;
          return (
            <button
              key={template.id}
              type="button"
              onClick={() => choose(template)}
              className="group text-left"
            >
              <div className="flex aspect-[8/5] items-center justify-center rounded-xl bg-ink-100 p-3 ring-2 ring-transparent transition group-hover:ring-emerald-500">
                <FloorPlanSvg document={template.document} width={260} height={150} />
              </div>
              <h2 className="mt-2.5 text-[15px] font-semibold">{roomTemplateName(t, template)}</h2>
              <p className="mt-0.5 flex items-center gap-1.5 text-xs text-ink-500">
                {t('rooms.templates.area', {
                  area: new Intl.NumberFormat(i18n.resolvedLanguage ?? 'tr', {
                    minimumFractionDigits: 1,
                    maximumFractionDigits: 1,
                  }).format(template.area),
                })}
                <span aria-hidden>·</span>
                <DoorOpen className="size-3.5" aria-hidden />
                {t('rooms.templates.openings', { windows, doors })}
              </p>
            </button>
          );
        })}
      </div>

      {selected && (
        <div
          className="fixed inset-0 z-40 flex items-end justify-center bg-ink-950/40 sm:items-center sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="template-dialog-title"
        >
          <Card className="w-full rounded-b-none bg-ink-50 p-5 shadow-xl sm:max-w-md sm:rounded-[20px]">
            <div className="flex items-center justify-between gap-3">
              <h2 id="template-dialog-title" className="text-[17px] font-semibold">
                {t('rooms.templates.confirmTitle')}
              </h2>
              <button
                type="button"
                onClick={() => setSelected(null)}
                aria-label={t('common.cancel')}
                className="flex size-9 items-center justify-center rounded-full text-ink-500 hover:bg-ink-100"
              >
                <X className="size-[18px]" aria-hidden />
              </button>
            </div>
            <div className="mt-4 flex h-36 items-center justify-center rounded-xl bg-ink-100">
              <FloorPlanSvg document={selected.document} width={240} height={130} />
            </div>
            <Field
              className="mt-4"
              autoFocus
              label={t('rooms.fields.name')}
              value={name}
              maxLength={80}
              onChange={(event) => setName(event.target.value)}
            />
            {Boolean(error) && (
              <Alert tone="danger" className="mt-3">
                {toErrorText(t, error)}
              </Alert>
            )}
            <Button
              block
              className="mt-4"
              loading={createRoom.isPending || createDesign.isPending}
              disabled={!name.trim()}
              onClick={() => void create()}
            >
              {t('rooms.templates.use')}
            </Button>
          </Card>
        </div>
      )}
    </section>
  );
}
