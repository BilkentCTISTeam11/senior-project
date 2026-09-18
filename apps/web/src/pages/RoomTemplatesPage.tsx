import { DoorOpen, LayoutTemplate, X } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { isApiError } from '../api/client';
import { Alert } from '../components/ui/Alert';
import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { Field } from '../components/ui/Field';
import { PageHeader } from '../components/ui/PageHeader';
import { FloorPlanSvg } from '../rooms/FloorPlanSvg';
import {
  type RoomView,
  useCreateDesign,
  useCreateFromTemplate,
  useTemplates,
} from '../rooms/rooms.api';

export function RoomTemplatesPage() {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const templates = useTemplates();
  const createRoom = useCreateFromTemplate();
  const createDesign = useCreateDesign();
  const [selected, setSelected] = useState<RoomView | null>(null);
  const [name, setName] = useState('');
  const [error, setError] = useState<unknown>();

  const choose = (template: RoomView) => {
    setSelected(template);
    setName(template.name);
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
      navigate(`/editor/${design.id}`);
    } catch (value) {
      if (isApiError(value) && value.code === 'QUOTA_EXCEEDED') {
        navigate('/plans', { state: { reason: 'quota' } });
        return;
      }
      setError(value);
    }
  };

  return (
    <section className="mx-auto max-w-4xl">
      <PageHeader title={t('rooms.templates.title')} back="/rooms/new" />
      <p className="mb-5 text-sm text-ink-500">{t('rooms.templates.body')}</p>
      {templates.isPending && <p className="text-ink-500">{t('common.loading')}</p>}
      {templates.isError && <Alert tone="danger">{t('common.error')}</Alert>}
      {templates.data?.length === 0 && (
        <Card className="flex flex-col items-center p-10 text-center">
          <LayoutTemplate className="size-8 text-ink-300" aria-hidden />
          <p className="mt-3 text-ink-500">{t('rooms.templates.empty')}</p>
        </Card>
      )}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {templates.data?.map((template) => {
          const doors = template.document.openings.filter(
            (opening) => opening.type === 'DOOR',
          ).length;
          const windows = template.document.openings.filter(
            (opening) => opening.type === 'WINDOW',
          ).length;
          return (
            <button
              key={template.id}
              type="button"
              onClick={() => choose(template)}
              className="overflow-hidden rounded-card border border-ink-200 bg-white text-left transition hover:border-ink-300 hover:shadow-sm"
            >
              <div className="flex h-44 items-center justify-center bg-ink-100/70 p-3">
                <FloorPlanSvg document={template.document} width={260} height={160} />
              </div>
              <div className="p-4">
                <h2 className="font-semibold">{template.name}</h2>
                <p className="mt-1 text-sm text-ink-500">
                  {t('rooms.templates.area', {
                    area: new Intl.NumberFormat(i18n.resolvedLanguage ?? 'tr', {
                      minimumFractionDigits: 1,
                      maximumFractionDigits: 1,
                    }).format(template.area),
                  })}
                </p>
                <p className="mt-1 flex items-center gap-1.5 text-xs text-ink-500">
                  <DoorOpen className="size-3.5" aria-hidden />
                  {t('rooms.templates.openings', { windows, doors })}
                </p>
              </div>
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
          <Card className="w-full rounded-b-none p-5 shadow-xl sm:max-w-md sm:rounded-card">
            <div className="flex items-center justify-between gap-3">
              <h2 id="template-dialog-title" className="text-lg font-semibold">
                {t('rooms.templates.confirmTitle')}
              </h2>
              <button
                type="button"
                onClick={() => setSelected(null)}
                aria-label={t('common.cancel')}
                className="flex size-9 items-center justify-center rounded-full hover:bg-ink-100"
              >
                <X className="size-5" aria-hidden />
              </button>
            </div>
            <div className="mt-4 flex h-36 items-center justify-center rounded-xl bg-ink-100/70">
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
                {isApiError(error) ? error.message : t('common.error')}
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
