import { Copy, DoorOpen, Edit3, FolderPlus, ImageOff, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import { isApiError } from '../api/client';
import { useMe } from '../auth/auth.api';
import { Alert } from '../components/ui/Alert';
import { Button } from '../components/ui/Button';
import { Card, SectionLabel } from '../components/ui/Card';
import { Field } from '../components/ui/Field';
import { PageHeader } from '../components/ui/PageHeader';
import { FloorPlanSvg } from '../rooms/FloorPlanSvg';
import { ONBOARDING_DISMISSED_KEY, RoomsOnboarding } from '../rooms/RoomsOnboarding';
import {
  type DesignView,
  type RoomView,
  useCreateDesign,
  useDeleteDesign,
  useDeleteRoom,
  useDesigns,
  useDuplicateDesign,
  useRenameDesign,
  useRooms,
  useUpdateRoom,
} from '../rooms/rooms.api';

type DialogState =
  | { kind: 'newDesign'; room: RoomView; name: string }
  | { kind: 'renameRoom'; room: RoomView; name: string }
  | { kind: 'renameDesign'; design: DesignView; name: string }
  | { kind: 'deleteRoom'; room: RoomView }
  | { kind: 'deleteDesign'; design: DesignView }
  | null;

export function RoomsPage() {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const me = useMe();
  const rooms = useRooms();
  const designs = useDesigns();
  const createDesign = useCreateDesign();
  const updateRoom = useUpdateRoom();
  const renameDesign = useRenameDesign();
  const duplicateDesign = useDuplicateDesign();
  const deleteRoom = useDeleteRoom();
  const deleteDesign = useDeleteDesign();
  const [dialog, setDialog] = useState<DialogState>(null);
  const [actionError, setActionError] = useState<unknown>();
  const dismissed = sessionStorage.getItem(ONBOARDING_DISMISSED_KEY) === 'true';

  if (me.isPending) return <p className="text-ink-500">{t('common.loading')}</p>;
  if (me.data?.onboardingSeen === false && !dismissed) {
    return <RoomsOnboarding onComplete={() => navigate('/rooms/new')} />;
  }

  const failOrQuota = (error: unknown) => {
    if (isApiError(error) && error.code === 'QUOTA_EXCEEDED') {
      navigate('/plans', { state: { reason: 'quota' } });
      return;
    }
    setActionError(error);
  };

  const submitDialog = async () => {
    if (!dialog) return;
    setActionError(undefined);
    try {
      if (dialog.kind === 'newDesign') {
        const created = await createDesign.mutateAsync({
          roomId: dialog.room.id,
          name: dialog.name.trim(),
        });
        navigate(`/editor/${created.id}`);
        return;
      }
      if (dialog.kind === 'renameRoom')
        await updateRoom.mutateAsync({ id: dialog.room.id, input: { name: dialog.name.trim() } });
      if (dialog.kind === 'renameDesign')
        await renameDesign.mutateAsync({ id: dialog.design.id, name: dialog.name.trim() });
      if (dialog.kind === 'deleteRoom') await deleteRoom.mutateAsync(dialog.room.id);
      if (dialog.kind === 'deleteDesign') await deleteDesign.mutateAsync(dialog.design.id);
      setDialog(null);
    } catch (error) {
      failOrQuota(error);
    }
  };

  const duplicate = async (design: DesignView) => {
    setActionError(undefined);
    try {
      await duplicateDesign.mutateAsync(design.id);
    } catch (error) {
      failOrQuota(error);
    }
  };

  const quota = me.data?.entitlements.rooms;
  const busy =
    createDesign.isPending ||
    updateRoom.isPending ||
    renameDesign.isPending ||
    deleteRoom.isPending ||
    deleteDesign.isPending;

  return (
    <section className="space-y-5">
      <PageHeader
        title={t('rooms.list.title')}
        actions={
          <Link
            to="/rooms/new"
            aria-label={t('rooms.list.create')}
            className="inline-flex h-10 items-center gap-2 rounded-xl bg-ink-950 px-3 text-sm font-semibold text-ink-50"
          >
            <Plus className="size-4" aria-hidden />
            <span className="hidden sm:inline">{t('rooms.list.create')}</span>
          </Link>
        }
      />
      {quota && (
        <p className="text-sm text-ink-500">
          {t('rooms.list.quota', { used: quota.used, limit: quota.limit ?? t('rooms.unlimited') })}
        </p>
      )}
      {Boolean(actionError) && (
        <Alert tone="danger">
          {isApiError(actionError) ? actionError.message : t('common.error')}
        </Alert>
      )}
      {(rooms.isPending || designs.isPending) && (
        <p className="text-ink-500">{t('common.loading')}</p>
      )}
      {(rooms.isError || designs.isError) && <Alert tone="danger">{t('common.error')}</Alert>}

      {rooms.data?.length === 0 && (
        <Card className="flex flex-col items-center p-10 text-center">
          <DoorOpen className="size-10 text-ink-300" aria-hidden />
          <h2 className="mt-3 text-lg font-semibold">{t('rooms.list.empty')}</h2>
          <p className="mt-1 text-sm text-ink-500">{t('rooms.list.emptyBody')}</p>
          <Link
            to="/rooms/new"
            className="mt-5 inline-flex h-12 items-center gap-2 rounded-xl bg-ink-950 px-5 font-semibold text-ink-50"
          >
            <Plus className="size-4" aria-hidden />
            {t('rooms.list.create')}
          </Link>
        </Card>
      )}

      <div className="space-y-4">
        {rooms.data?.map((room) => {
          const roomDesigns = designs.data?.filter((design) => design.roomId === room.id) ?? [];
          return (
            <details
              key={room.id}
              className="group rounded-card border border-ink-200 bg-white"
              open={roomDesigns.length > 0}
            >
              <summary className="cursor-pointer list-none p-4 marker:hidden">
                <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
                  <div className="flex h-28 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-ink-50 sm:w-40">
                    <FloorPlanSvg document={room.document} width={160} height={108} />
                  </div>
                  <div className="min-w-0 flex-1">
                    <h2 className="truncate text-lg font-semibold">{room.name}</h2>
                    <p className="mt-1 text-sm text-ink-500">{t(`rooms.sources.${room.source}`)}</p>
                    <p className="mt-2 text-sm text-ink-700">
                      {t('rooms.list.roomMeta', {
                        area: new Intl.NumberFormat(i18n.resolvedLanguage ?? 'tr', {
                          minimumFractionDigits: 1,
                          maximumFractionDigits: 1,
                        }).format(room.area),
                        ceiling: new Intl.NumberFormat(i18n.resolvedLanguage ?? 'tr', {
                          minimumFractionDigits: 2,
                          maximumFractionDigits: 2,
                        }).format(room.ceilingHeight),
                        designs: roomDesigns.length,
                      })}
                    </p>
                    <p className="mt-1 text-xs text-ink-500">
                      {t('rooms.list.updated', {
                        date: new Date(room.updatedAt).toLocaleDateString(
                          i18n.resolvedLanguage ?? 'tr',
                        ),
                      })}
                    </p>
                  </div>
                  <span className="text-sm font-medium text-ink-500 group-open:hidden">
                    {t('rooms.list.expand')}
                  </span>
                  <span className="hidden text-sm font-medium text-ink-500 group-open:inline">
                    {t('rooms.list.collapse')}
                  </span>
                </div>
              </summary>
              <div className="border-t border-ink-200 px-4 pb-4 pt-3">
                <div className="flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => setDialog({ kind: 'newDesign', room, name: room.name })}
                  >
                    <FolderPlus className="size-4" aria-hidden />
                    {t('rooms.actions.newDesign')}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => setDialog({ kind: 'renameRoom', room, name: room.name })}
                  >
                    <Edit3 className="size-4" aria-hidden />
                    {t('rooms.actions.renameRoom')}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="text-danger-600"
                    onClick={() => setDialog({ kind: 'deleteRoom', room })}
                  >
                    <Trash2 className="size-4" aria-hidden />
                    {t('rooms.actions.deleteRoom')}
                  </Button>
                </div>
                <SectionLabel className="mt-5">{t('rooms.list.designs')}</SectionLabel>
                {roomDesigns.length === 0 ? (
                  <p className="mt-2 text-sm text-ink-500">{t('rooms.list.noDesigns')}</p>
                ) : (
                  <div className="mt-2 divide-y divide-ink-200 rounded-xl border border-ink-200">
                    {roomDesigns.map((design) => (
                      <div
                        key={design.id}
                        className="flex flex-col gap-3 p-3 sm:flex-row sm:items-center"
                      >
                        <div className="flex size-12 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-ink-100">
                          {design.thumbnailUrl ? (
                            <img
                              src={design.thumbnailUrl}
                              alt=""
                              className="size-full object-cover"
                            />
                          ) : (
                            <ImageOff className="size-4 text-ink-300" aria-hidden />
                          )}
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="truncate font-medium">{design.name}</p>
                          <p className="text-xs text-ink-500">
                            {t('rooms.list.designMeta', {
                              version: design.version,
                              items: design.itemCount,
                            })}
                          </p>
                        </div>
                        <div className="flex flex-wrap gap-1">
                          <Link
                            to={`/editor/${design.id}`}
                            className="inline-flex h-9 items-center rounded-lg bg-ink-950 px-3 text-sm font-semibold text-ink-50"
                          >
                            {t('rooms.actions.openDesign')}
                          </Link>
                          <Button
                            size="sm"
                            variant="ghost"
                            aria-label={t('rooms.actions.renameDesign')}
                            onClick={() =>
                              setDialog({ kind: 'renameDesign', design, name: design.name })
                            }
                          >
                            <Edit3 className="size-4" aria-hidden />
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            aria-label={t('rooms.actions.duplicateDesign')}
                            loading={duplicateDesign.isPending}
                            onClick={() => void duplicate(design)}
                          >
                            <Copy className="size-4" aria-hidden />
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            className="text-danger-600"
                            aria-label={t('rooms.actions.deleteDesign')}
                            onClick={() => setDialog({ kind: 'deleteDesign', design })}
                          >
                            <Trash2 className="size-4" aria-hidden />
                          </Button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </details>
          );
        })}
      </div>

      {dialog && (
        <div
          className="fixed inset-0 z-40 flex items-center justify-center bg-ink-950/40 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="room-dialog-title"
        >
          <Card className="w-full max-w-md p-5 shadow-xl">
            <h2 id="room-dialog-title" className="text-lg font-semibold">
              {t(`rooms.dialogs.${dialog.kind}.title`)}
            </h2>
            {'name' in dialog ? (
              <Field
                className="mt-4"
                autoFocus
                label={t('rooms.dialogs.name')}
                value={dialog.name}
                maxLength={80}
                onChange={(event) => setDialog({ ...dialog, name: event.target.value })}
              />
            ) : (
              <p className="mt-2 text-sm text-ink-700">
                {t(`rooms.dialogs.${dialog.kind}.body`, {
                  name: dialog.kind === 'deleteRoom' ? dialog.room.name : dialog.design.name,
                })}
              </p>
            )}
            <div className="mt-5 flex justify-end gap-2">
              <Button size="sm" variant="secondary" onClick={() => setDialog(null)}>
                {t('common.cancel')}
              </Button>
              <Button
                size="sm"
                variant={dialog.kind.startsWith('delete') ? 'danger' : 'primary'}
                loading={busy}
                disabled={'name' in dialog && !dialog.name.trim()}
                onClick={() => void submitDialog()}
              >
                {t(dialog.kind.startsWith('delete') ? 'rooms.actions.delete' : 'common.save')}
              </Button>
            </div>
          </Card>
        </div>
      )}
    </section>
  );
}
