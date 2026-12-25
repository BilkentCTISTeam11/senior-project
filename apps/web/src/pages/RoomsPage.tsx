import { ChevronDown, DoorOpen, Plus } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigate } from 'react-router';
import { COMPOSE_PARAM_MAX, decodeComposeDraft } from '@keyif/scene-schema';
import { fetchProductsBatch } from '../editor/editor.api';
import { placementSearch } from '../editor/usePlaceProduct';
import { useMe } from '../auth/auth.api';
import { SaveErrorAlert } from '../components/SaveErrorAlert';
import { Alert } from '../components/ui/Alert';
import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { Field } from '../components/ui/Field';
import { HomePlanThumb } from '../rooms/HomePlanThumb';
import { useHomes } from '../rooms/homes.api';
import { modularCopy } from '../configurator/modularCopy';
import { fetchModularById } from '../configurator/modular.api';
import { composeSearch, useOpenRoom } from '../rooms/useOpenRoom';
import { groupRoomsByHome } from '../rooms/savedHomes';
import { RoomDetails, type RoomActions, type RoomDialog } from '../rooms/RoomDetails';
import { RoomGridCard } from '../rooms/RoomGridCard';
import { RoomPicture } from '../rooms/RoomPicture';
import { RoomsViewSwitch } from '../rooms/RoomsViewSwitch';
import { type RoomsView, readRoomsView, saveRoomsView } from '../rooms/roomsViewPref';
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

import { ShareDialog } from '../editor/share/ShareDialog';

/** Only the first sections fetch their home detail for a thumbnail. */
const THUMB_SECTIONS = 5;

type DialogState = RoomDialog | null;

/** MOD-FIX-01 E: the module count of a valid `compose` draft next to `place` (same cap as `composeSearch`), else null. */
function composeModuleCount(value: string | null, place: string): number | null {
  return composeFacts(value, place)?.count ?? null;
}

/** The module count and the system id of a valid `compose` draft next to `place`, else null. */
function composeFacts(value: string | null, place: string): { count: number; systemId: string } | null {
  if (!place || !value || value.length > COMPOSE_PARAM_MAX) return null;
  const decoded = decodeComposeDraft(value);
  // MOD-7 7b: free members (ottomans, `o`) are modules of the group too, as the configurator counts them.
  return decoded.ok ? { count: decoded.draft.m.length + (decoded.draft.o?.length ?? 0), systemId: decoded.draft.s } : null;
}

/** Screen 16 — My Rooms · saved designs [FR-ROOM-06 · FR-DSN-12 · UC-24]: a list row or a grid card per room, "Aç" opens the latest design. */
export function RoomsPage() {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const location = useLocation();
  const place = placementSearch(new URLSearchParams(location.search).get('place') ?? (location.state as { placeProductId?: string } | null)?.placeProductId);
  const editorSearch = place + composeSearch(new URLSearchParams(location.search).get('compose'), place);
  // MOD-FIX-01 E: a configurator hand-off names the sofa and its module count; anything else keeps the product banner.
  const composeCount = composeModuleCount(new URLSearchParams(location.search).get('compose'), place);
  const stateName = (location.state as { composeName?: unknown } | null)?.composeName;
  const stateKind = (location.state as { composeKind?: unknown } | null)?.composeKind;
  // MOD-9d: the navigation state does not survive a sign-in or sign-up redirect, an embed hand-off or a shared link, so the
  // system the draft names is read then (public, ACTIVE only); a failed read keeps the generic sofa wording as before.
  const composeSystemId = typeof stateName === 'string' && stateName ? null : (composeFacts(new URLSearchParams(location.search).get('compose'), place)?.systemId ?? null);
  const [composeSystem, setComposeSystem] = useState<{ id: string; name: string; kind: unknown } | null>(null);
  useEffect(() => {
    let active = true;
    if (composeSystemId) void fetchModularById(composeSystemId).then((view) => { if (active) setComposeSystem({ id: composeSystemId, name: view.system.name, kind: view.system.kind }); }).catch(() => {});
    return () => { active = false; };
  }, [composeSystemId]);
  const lookedUp = composeSystemId && composeSystem?.id === composeSystemId ? composeSystem : null;
  const composeName = lookedUp ? lookedUp.name : stateName;
  // MOD-9c: a storage hand-off reads "… raf sistemi"; no kind (an unknown system) keeps the sofa wording.
  const composeKind = (lookedUp ? lookedUp.kind : stateKind) === 'STORAGE' ? 'STORAGE' : null;
  const copy = modularCopy(composeKind);
  const [productName, setProductName] = useState('');
  useEffect(() => {
    let active = true;
    if (place) void fetchProductsBatch([place.slice(7)]).then(([product]) => { if (active) setProductName(product?.name ?? ''); }).catch(() => {});
    return () => { active = false; };
  }, [place]);
  const placeLabel =
    composeCount !== null
      ? t('placement.chooseComposition', {
          name: typeof composeName === 'string' && composeName ? t(copy('placement.systemSofa'), { system: composeName }) : t(copy('placement.sofa')),
          count: composeCount,
        })
      : t('placement.choose', { name: productName || t('placement.product') });
  const me = useMe();
  const rooms = useRooms();
  const homes = useHomes();
  const designs = useDesigns();
  const openRoomHook = useOpenRoom();
  const createDesign = useCreateDesign();
  const updateRoom = useUpdateRoom();
  const renameDesign = useRenameDesign();
  const duplicateDesign = useDuplicateDesign();
  const deleteRoom = useDeleteRoom();
  const deleteDesign = useDeleteDesign();
  const [sharedDesign, setSharedDesign] = useState<DesignView | null>(null);
  const [dialog, setDialog] = useState<DialogState>(null);
  const [actionError, setActionError] = useState<unknown>();
  const [view, setView] = useState(readRoomsView);
  const dismissed = sessionStorage.getItem(ONBOARDING_DISMISSED_KEY) === 'true';

  if (me.isPending) return <p className="text-ink-500">{t('common.loading')}</p>;
  if (!place && me.data?.onboardingSeen === false && !dismissed) {
    // Skipped: the same address again shows My Rooms, as the introduction is now dismissed.
    return <RoomsOnboarding search={editorSearch} onComplete={(to) => navigate(to ?? `/rooms${editorSearch}`, { replace: !to })} />;
  }

  /** Opens or closes a dialog; an earlier action's error does not follow into it. */
  const showDialog = (next: DialogState) => {
    setActionError(undefined);
    setDialog(next);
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
        navigate(`/editor/${created.id}${editorSearch}`);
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
      setActionError(error);
    }
  };

  const duplicate = async (design: DesignView) => {
    setActionError(undefined);
    try {
      await duplicateDesign.mutateAsync(design.id);
    } catch (error) {
      setActionError(error);
    }
  };

  const groups = groupRoomsByHome(rooms.data ?? [], homes.data, i18n.resolvedLanguage);
  const quota = me.data?.entitlements.rooms;
  // PRO-V1-2: client projects are a Pro tool; a downgraded user still reaches /projects by its address.
  const showProjects = me.data?.entitlements.proTools === true;
  const busy =
    createDesign.isPending ||
    updateRoom.isPending ||
    renameDesign.isPending ||
    deleteRoom.isPending ||
    deleteDesign.isPending;
  const fmtArea = (n: number) =>
    new Intl.NumberFormat(i18n.resolvedLanguage ?? 'tr', {
      minimumFractionDigits: 1,
      maximumFractionDigits: 1,
    }).format(n);

  const chooseView = (next: RoomsView) => {
    setView(next);
    saveRoomsView(next);
  };
  const actions: RoomActions = {
    place,
    editorSearch,
    duplicating: duplicateDesign.isPending,
    showDialog,
    onDuplicate: (design) => void duplicate(design),
    onShare: setSharedDesign,
  };
  const gridClass = 'grid grid-flow-row-dense grid-cols-2 gap-3 lg:grid-cols-3';

  const renderRoom = (room: RoomView) => {
    const roomDesigns = designs.data?.filter((design) => design.roomId === room.id) ?? [];
    const meta = { area: fmtArea(room.area), designs: roomDesigns.length };
    if (view === 'grid') {
      return (
        <RoomGridCard
          key={room.id}
          room={room}
          roomDesigns={roomDesigns}
          meta={t('rooms.list.gridMeta', meta)}
          actions={actions}
          openReady={openRoomHook.ready}
          onOpen={() => openRoomHook.open(room)}
        />
      );
    }
    return (
      <details key={room.id} open={Boolean(place)} className="group rounded-xl border border-ink-200 bg-ink-50">
        {/* <summary> must be the first child of <details>; the whole row toggles, "Aç" opens the editor. */}
        <summary className="flex cursor-pointer list-none items-center gap-3 p-3 marker:hidden md:gap-4 [&::-webkit-details-marker]:hidden">
          <div className="flex h-[72px] w-[72px] shrink-0 items-center justify-center overflow-hidden rounded-lg bg-ink-100">
            <RoomPicture room={room} designs={roomDesigns} planWidth={72} planHeight={60} />
          </div>
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-sm font-semibold">{room.name}</h2>
            <p className="mt-0.5 text-xs text-ink-500">
              {t('rooms.list.roomMeta', {
                ...meta,
                ceiling: new Intl.NumberFormat(i18n.resolvedLanguage ?? 'tr', {
                  minimumFractionDigits: 2,
                  maximumFractionDigits: 2,
                }).format(room.ceilingHeight),
              })}
            </p>
            <p className="hidden text-[11px] text-ink-500 sm:block">
              {t('rooms.sources.' + room.source)} ·{' '}
              {t('rooms.list.updated', {
                date: new Date(room.updatedAt).toLocaleDateString(
                  i18n.resolvedLanguage ?? 'tr',
                ),
              })}
            </p>
          </div>
          <button
            type="button"
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              openRoomHook.open(room);
            }}
            aria-disabled={!openRoomHook.ready || undefined}
            className="inline-flex h-8 items-center rounded-lg bg-emerald-500 px-3 text-xs font-semibold text-white hover:bg-emerald-600"
          >
            {t(place ? 'placement.here' : 'rooms.list.open')}
          </button>
          <span
            className="flex size-8 items-center justify-center rounded-full text-ink-500"
            aria-hidden
          >
            <ChevronDown className="size-4 transition-transform group-open:rotate-180" />
          </span>
        </summary>
        <div className="border-t border-ink-200 px-3 pb-3 pt-3">
          <RoomDetails room={room} roomDesigns={roomDesigns} actions={actions} />
        </div>
      </details>
    );
  };

  return (
    <section className="space-y-4">
      {place && <Alert><div className="flex items-center justify-between gap-3"><span>{placeLabel}</span><Button variant="ghost" onClick={() => navigate('/rooms', { replace: true, state: null })}>{t('common.cancel')}</Button></div></Alert>}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">{t('rooms.list.title')}</h1>
          {quota && (
            <p className="text-xs text-ink-500">
              {t('rooms.list.quota', {
                used: quota.used,
                limit: quota.limit ?? t('rooms.unlimited'),
              })}
            </p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {rooms.data?.length !== 0 && <RoomsViewSwitch view={view} onChange={chooseView} />}
          {!place && showProjects && (
            <Link
              to="/projects"
              className="inline-flex h-9 items-center rounded-lg border border-ink-200 bg-white px-3 text-[13px] font-semibold text-ink-950 hover:bg-ink-100"
            >
              {t('projects.myProjects')}
            </Link>
          )}
          {!place && (
            <Link
              to="/buildings"
              className="inline-flex h-9 items-center rounded-lg border border-ink-200 bg-white px-3 text-[13px] font-semibold text-ink-950 hover:bg-ink-100"
            >
              {t('buildings.myBuildings')}
            </Link>
          )}
          <Link
            to={`/rooms/new${editorSearch}`}
            className="inline-flex h-9 items-center gap-1 rounded-lg bg-emerald-500 px-3 text-[13px] font-semibold text-white hover:bg-emerald-600"
          >
            <Plus className="size-4" aria-hidden />
            {t('rooms.list.new')}
          </Link>
        </div>
      </div>
      {Boolean(actionError) && !dialog && <SaveErrorAlert error={actionError} />}
      {(rooms.isPending || designs.isPending) && (
        <p className="text-ink-500">{t('common.loading')}</p>
      )}
      {(rooms.isError || designs.isError) && <Alert tone="danger">{t('common.error')}</Alert>}

      {rooms.data?.length === 0 && (
        <div className="flex flex-col items-center rounded-xl border border-ink-200 bg-ink-50 p-10 text-center">
          <DoorOpen className="size-10 text-ink-300" aria-hidden />
          <h2 className="mt-3 text-lg font-semibold">{t('rooms.list.empty')}</h2>
          <p className="mt-1 text-sm text-ink-500">{t('rooms.list.emptyBody')}</p>
          <Link
            to={`/rooms/new${editorSearch}`}
            className="mt-5 inline-flex h-11 items-center gap-2 rounded-lg bg-emerald-500 px-5 text-sm font-semibold text-white hover:bg-emerald-600"
          >
            <Plus className="size-4" aria-hidden />
            {t('rooms.list.create')}
          </Link>
        </div>
      )}

      <div className="space-y-3">
        {groups.sections.map(({ home, rooms: homeRooms }, index) => (
          <section key={home.id} className="space-y-3" aria-labelledby={`home-${home.id}`} data-testid={`home-section-${home.id}`}>
            <div className="flex items-center gap-3 rounded-xl border border-ink-200 bg-white p-3">
              <HomePlanThumb homeId={home.id} enabled={index < THUMB_SECTIONS} />
              <div className="min-w-0 flex-1">
                <h2 id={`home-${home.id}`} title={home.name} className="truncate text-sm font-semibold">{home.name}</h2>
                <p className="mt-0.5 text-xs text-ink-500">
                  {t('homes.meta', { rooms: t('homes.roomCount', { count: homeRooms.length }), levels: t('homes.levelCount', { count: home.levelCount }) })}
                </p>
              </div>
              <Link
                to={`/homes/${home.id}${place}`}
                aria-label={t('homes.openNamed', { name: home.name })}
                className="inline-flex h-8 items-center rounded-lg bg-emerald-500 px-3 text-xs font-semibold text-white hover:bg-emerald-600"
              >
                {t('homes.open')}
              </Link>
            </div>
            <div className={view === 'grid' ? gridClass : 'space-y-3'}>{homeRooms.map(renderRoom)}</div>
          </section>
        ))}
        {view === 'grid' ? (
          groups.plain.length > 0 && <div className={gridClass}>{groups.plain.map(renderRoom)}</div>
        ) : (
          groups.plain.map(renderRoom)
        )}
      </div>

      {openRoomHook.dialog}
      {sharedDesign && <ShareDialog designId={sharedDesign.id} name={sharedDesign.name} onClose={() => setSharedDesign(null)} />}
      {dialog && (
        <div
          className="fixed inset-0 z-40 flex items-center justify-center bg-ink-950/40 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="room-dialog-title"
        >
          <Card className="w-full max-w-md rounded-[20px] bg-ink-50 p-5 shadow-xl">
            <h2 id="room-dialog-title" className="text-[17px] font-semibold">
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
            {Boolean(actionError) && <SaveErrorAlert error={actionError} className="mt-3" />}
            <div className="mt-5 flex justify-end gap-2">
              <Button size="sm" variant="secondary" onClick={() => showDialog(null)}>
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
