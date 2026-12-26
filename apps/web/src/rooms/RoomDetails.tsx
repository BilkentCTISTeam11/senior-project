import { Copy, Edit3, FolderPlus, ImageOff, Share2, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { Button } from '../components/ui/Button';
import { SectionLabel } from '../components/ui/Card';
import type { DesignView, RoomView } from './rooms.api';

export type RoomDialog =
  | { kind: 'newDesign'; room: RoomView; name: string }
  | { kind: 'renameRoom'; room: RoomView; name: string }
  | { kind: 'renameDesign'; design: DesignView; name: string }
  | { kind: 'deleteRoom'; room: RoomView }
  | { kind: 'deleteDesign'; design: DesignView };

export interface RoomActions {
  /** The `place` / `compose` query every editor link keeps; `place` is empty outside placement mode. */
  place: string;
  editorSearch: string;
  duplicating: boolean;
  showDialog: (dialog: RoomDialog) => void;
  onDuplicate: (design: DesignView) => void;
  onShare: (design: DesignView) => void;
}

/** Everything a room offers besides "open": its actions and its designs. Shared by the list row and the grid card. */
export function RoomDetails({ room, roomDesigns, actions }: { room: RoomView; roomDesigns: DesignView[]; actions: RoomActions }) {
  const { t } = useTranslation();
  const { place, editorSearch, duplicating, showDialog, onDuplicate, onShare } = actions;
  return (
    <>
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="secondary"
          className="max-md:min-h-11"
          onClick={() => showDialog({ kind: 'newDesign', room, name: room.name })}
        >
          <FolderPlus className="size-4" aria-hidden />
          {t('rooms.actions.newDesign')}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          className="max-md:min-h-11"
          onClick={() => showDialog({ kind: 'renameRoom', room, name: room.name })}
        >
          <Edit3 className="size-4" aria-hidden />
          {t('rooms.actions.renameRoom')}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          className="text-danger-600 max-md:min-h-11"
          onClick={() => showDialog({ kind: 'deleteRoom', room })}
        >
          <Trash2 className="size-4" aria-hidden />
          {t('rooms.actions.deleteRoom')}
        </Button>
      </div>
      <SectionLabel className="mt-4">{t('rooms.list.designs')}</SectionLabel>
      {roomDesigns.length === 0 ? (
        <p className="mt-2 text-sm text-ink-500">{t('rooms.list.noDesigns')}</p>
      ) : (
        <div className="mt-2 divide-y divide-ink-200 rounded-xl border border-ink-200 bg-white">
          {roomDesigns.map((design) => (
            <div
              key={design.id}
              className="flex flex-col gap-3 p-3 sm:flex-row sm:items-center"
            >
              <div className="flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-ink-100">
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
                <p className="truncate text-sm font-medium">{design.name}</p>
                <p className="text-xs text-ink-500">
                  {t('rooms.list.designMeta', {
                    version: design.version,
                    items: design.itemCount,
                  })}
                </p>
              </div>
              <div className="flex flex-wrap gap-1">
                <Link
                  to={`/editor/${design.id}${editorSearch}`}
                  className="inline-flex h-8 items-center rounded-lg bg-emerald-500 max-md:min-h-11 px-3 text-xs font-semibold text-white hover:bg-emerald-600"
                >
                  {t(place ? 'placement.here' : 'rooms.actions.openDesign')}
                </Link>
                <Button
                  size="sm"
                  variant="ghost"
                  className="max-md:min-h-11 max-md:min-w-11"
                  aria-label={t('rooms.actions.renameDesign')}
                  onClick={() =>
                    showDialog({ kind: 'renameDesign', design, name: design.name })
                  }
                >
                  <Edit3 className="size-4" aria-hidden />
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  className="max-md:min-h-11 max-md:min-w-11"
                  aria-label={t('rooms.actions.duplicateDesign')}
                  loading={duplicating}
                  onClick={() => onDuplicate(design)}
                >
                  <Copy className="size-4" aria-hidden />
                </Button>
                <Button size="sm" variant="ghost" className="max-md:min-h-11 max-md:min-w-11" aria-label={t('editor.share')} onClick={() => onShare(design)}><Share2 className="size-4" aria-hidden /></Button>
                <Button
                  size="sm"
                  variant="ghost"
                  className="text-danger-600 max-md:min-h-11 max-md:min-w-11"
                  aria-label={t('rooms.actions.deleteDesign')}
                  onClick={() => showDialog({ kind: 'deleteDesign', design })}
                >
                  <Trash2 className="size-4" aria-hidden />
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}
    </>
  );
}
