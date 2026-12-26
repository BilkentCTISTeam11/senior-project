import { Camera, MoreHorizontal, Pencil, Plus, RotateCcw, Trash2 } from 'lucide-react';
import { type KeyboardEvent, useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { SAVED_CAMERA_NAME_MAX, SAVED_CAMERAS_MAX, type SavedCamera } from '@keyif/scene-schema';
import { cn } from '../../lib/cn';
import { type CameraMode, type NoticeParams, presentationBlockReason, useEditorStore } from '../editor.store';
import { cameraLensEnabled } from '../cameraLens';
import { isSavedCameraMode, nextCameraName } from '../savedCameraSource';
import { unfoldingBlockReason, wallUnfoldingEnabled } from '../unfolding';
import { DropdownMenu, MenuItem, MenuSeparator } from './DropdownMenu';
import { Fab } from './Fab';
import { UnfoldingDialog } from './UnfoldingDialog';
import { useRenderUi } from '../render/renderUi.store';

/** Every camera view, in the order the menu lists them. */
const VIEWS: { mode: CameraMode; labelKey: string }[] = [
  { mode: 'ORBIT', labelKey: 'editor.modes.orbit' },
  { mode: 'TOP_3D', labelKey: 'editor.modes.top3d' },
  { mode: 'DOLLHOUSE', labelKey: 'editor.modes.dollhouse' },
  { mode: 'ELEVATION', labelKey: 'editor.modes.elevation' },
  { mode: 'TOP_DOWN', labelKey: 'editor.modes.topDown' },
  { mode: 'FLOOR_PLAN', labelKey: 'editor.plan' },
];

/**
 * "Kamera" dropdown, the first button of the bottom-left row: the one place to choose a view — the
 * walkthrough first, then 3D, 3D top-down, dollhouse, elevation, 2D top-down and plan — with the
 * current one checked. Choosing the view that is already current pulls the camera back to that
 * view's starting position (so "3D üstten" always returns to the spot above the room's middle).
 * Opens upwards from the button's left edge. Resetting the view is its own button
 * ({@link ResetViewButton}). S1-01: below the views, the design's saved cameras (see {@link SavedCameras}).
 */
export function CameraMenu() {
  // Kept outside the menu: the dialog stays open when the menu closes.
  const [unfolding, setUnfolding] = useState(false);
  return (
    <>
      <ViewMenu onUnfolding={() => setUnfolding(true)} />
      {unfolding && <UnfoldingDialog onClose={() => setUnfolding(false)} />}
    </>
  );
}

function ViewMenu({ onUnfolding }: { onUnfolding: () => void }) {
  const { t } = useTranslation();
  const mode = useEditorStore((s) => s.cameraMode);
  const setCameraMode = useEditorStore((s) => s.setCameraMode);
  const requestCamera = useEditorStore((s) => s.requestCamera);
  const enterWalkthrough = useEditorStore((s) => s.enterWalkthrough);

  return (
    <DropdownMenu
      label={t('editor.camera')}
      icon={<Camera className="size-5" aria-hidden />}
      // Grows past w-56 for the saved camera rows, never past the phone screen (width or height): the whole panel scrolls, with a
      // fade at its bottom edge while more is below (see SavedCameras).
      panelClassName="bottom-full left-0 mb-2 w-64 max-w-[calc(100vw-2rem)] max-h-[calc(100dvh-6rem)] overflow-y-auto md:max-h-[calc(100dvh-7rem)]"
    >
      {(close) => (
        <>
          <MenuItem
            checked={mode === 'WALKTHROUGH'}
            onClick={() => {
              enterWalkthrough();
              close();
            }}
          >
            {t('editor.walkthrough.enter')}
          </MenuItem>
          {VIEWS.map(({ mode: view, labelKey }) => (
            <MenuItem
              key={view}
              checked={mode === view}
              onClick={() => {
                if (mode === view) requestCamera('reset');
                else setCameraMode(view);
                close();
              }}
            >
              {t(labelKey)}
            </MenuItem>
          ))}
          <LensItem close={close} />
          <UnfoldingItem
            onOpen={() => {
              onUnfolding();
              close();
            }}
          />
          {/* LV-8i: Render (flag VITE_RENDER); refused with a plain text unless the camera is inside the room. */}
          {import.meta.env.VITE_RENDER === 'true' && (
            <MenuItem
              onClick={() => {
                useRenderUi.getState().openRender();
                close();
              }}
            >
              {t('render.button')}
            </MenuItem>
          )}
          <PresentationItems close={close} />
          <SavedCameras close={close} />
        </>
      )}
    </DropdownMenu>
  );
}

/** v1-7a: "Lens ayarları" (build flag VITE_CAMERA_LENS): opens the lens panel. Not for a viewer, during an AI phase or in the walkthrough. */
function LensItem({ close }: { close: () => void }) {
  const { t } = useTranslation();
  const available = useEditorStore((s) => !s.readOnly && s.aiPhase === 'idle' && s.cameraMode !== 'WALKTHROUGH');
  if (!cameraLensEnabled() || !available) return null;
  return (
    <MenuItem
      onClick={() => {
        useEditorStore.getState().openSheet('cameraLens');
        close();
      }}
    >
      {t('editor.lens.open')}
    </MenuItem>
  );
}

/** PRO-V2-13: "Duvar açınımını indir" (build flag VITE_WALL_UNFOLDING), disabled with the reason during an AI phase or a draft. Not for a viewer or in the walkthrough. */
function UnfoldingItem({ onOpen }: { onOpen: () => void }) {
  const { t } = useTranslation();
  const reasonId = useId();
  const available = useEditorStore((s) => !s.readOnly && s.room !== null && s.cameraMode !== 'WALKTHROUGH');
  const blocked = useEditorStore(unfoldingBlockReason);
  if (!wallUnfoldingEnabled() || !available) return null;
  return (
    <>
      <MenuItem disabled={blocked !== null} describedBy={blocked ? reasonId : undefined} onClick={onOpen}>
        {t('editor.unfolding.open')}
      </MenuItem>
      {blocked && (
        <p id={reasonId} className="px-3 pb-1 text-xs text-ink-600">
          {t(blocked)}
        </p>
      )}
    </>
  );
}

/**
 * S1-02 (P1, P4): "Sunum modu" (disabled with the reason where it is refused: the plan, the walkthrough, an AI phase) and its two
 * switches, "Seçim çerçevesi" and "Ölçü etiketi" (session memory, set before entering). A read-only viewer never sees an outline
 * or a size label, so the switches are not offered there.
 */
function PresentationItems({ close }: { close: () => void }) {
  const { t } = useTranslation();
  const ids = useId();
  const reasonId = `${ids}-presentation-reason`;
  const renderOpen = useRenderUi((s) => s.open);
  const blocked = useEditorStore((s) => presentationBlockReason(s, renderOpen));
  const readOnly = useEditorStore((s) => s.readOnly);
  const options = useEditorStore((s) => s.presentationOptions);
  const setOption = useEditorStore((s) => s.setPresentationOption);
  return (
    <>
      <MenuSeparator />
      <MenuItem
        disabled={blocked !== null}
        describedBy={blocked ? reasonId : undefined}
        onClick={() => {
          if (useEditorStore.getState().enterPresentation()) close();
        }}
      >
        {t('editor.presentation.enter')}
      </MenuItem>
      {blocked && (
        <p id={reasonId} className="px-3 pb-1 text-xs text-ink-600">
          {t(blocked)}
        </p>
      )}
      {!readOnly && (
        <>
          <MenuItem toggled={options.outline} onClick={() => setOption('outline', !options.outline)}>
            {t('editor.presentation.outline')}
          </MenuItem>
          <MenuItem toggled={options.sizeLabel} onClick={() => setOption('sizeLabel', !options.sizeLabel)}>
            {t('editor.presentation.sizeLabel')}
          </MenuItem>
        </>
      )}
    </>
  );
}

const NO_CAMERAS: SavedCamera[] = [];
const rowButton =
  'flex h-11 items-center rounded-lg px-3 text-left text-sm text-ink-950 hover:bg-ink-100 md:h-10 disabled:cursor-not-allowed disabled:opacity-40';
const smallButton = 'h-9 shrink-0 rounded-lg px-3 text-sm font-medium';
/** A row action ("Yeniden adlandır", "Sil"): a full-width menu row indented under its camera, icon + label on one line. */
const actionRow =
  'flex h-11 w-full items-center gap-2.5 whitespace-nowrap rounded-lg pl-9 pr-3 text-left text-sm hover:bg-ink-100 md:h-10';
const inputClass =
  'h-9 min-w-0 flex-1 rounded-lg border border-ink-300 bg-white px-2 text-sm text-ink-950 focus:border-ink-950 focus:outline-none';

/** The text field keys stay in the field: the menu's own Escape / arrow / Home / End / Tab handling listens on the window. */
function fieldKeys(e: KeyboardEvent<HTMLInputElement>, submit: () => void, cancel: () => void) {
  e.stopPropagation();
  if (e.key === 'Enter') {
    e.preventDefault();
    submit();
  } else if (e.key === 'Escape') {
    e.preventDefault();
    cancel();
  }
}

type Failure = { key: string; params?: NoticeParams } | null;

/**
 * S1-01 §6: "Bu görünümü kaydet" (an inline name field: Enter saves, Escape cancels) and the saved cameras in save order (a tap
 * restores; "…" opens rename and delete, delete with a one-line confirmation since it cannot be undone, spec D2). Without saved
 * cameras there is no list header, only the save item. While `savedCamerasEnabled` is off the save item and rename are hidden; stored
 * cameras still restore and delete. A viewer (read-only, an AI phase) can restore only.
 */
function SavedCameras({ close }: { close: () => void }) {
  const { t } = useTranslation();
  const cameras = useEditorStore((s) => s.scene?.cameras ?? NO_CAMERAS);
  const enabled = useEditorStore((s) => s.savedCamerasEnabled);
  const locked = useEditorStore((s) => s.readOnly || s.aiPhase !== 'idle');
  const readOnly = useEditorStore((s) => s.readOnly);
  const mode = useEditorStore((s) => s.cameraMode);
  const inspecting = useEditorStore((s) => s.inspect !== null);
  const [name, setName] = useState<string | null>(null);
  const [failure, setFailure] = useState<Failure>(null);
  const [rowOpen, setRowOpen] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; value: string } | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const saveItem = useRef<HTMLDivElement>(null);
  const ids = useId();
  const reasonId = `${ids}-reason`;
  const errorId = `${ids}-error`;

  if (!enabled && cameras.length === 0) return null;

  const blocked = readOnly
    ? 'editor.cameras.readOnly'
    : locked
      ? 'editor.cameras.aiLocked'
      : !isSavedCameraMode(mode)
        ? 'editor.cameras.unavailableView'
        : inspecting
          ? 'editor.cameras.unavailableInspect'
          : cameras.length >= SAVED_CAMERAS_MAX
            ? 'editor.cameras.limit'
            : null;
  const focusSaveItem = () => saveItem.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
  const resetRow = () => {
    setRowOpen(null);
    setRenaming(null);
    setConfirming(null);
    setFailure(null);
  };

  const submitSave = () => {
    if (name === null) return;
    const result = useEditorStore.getState().saveCamera(name);
    if (!result.ok) {
      setFailure({ key: result.reason, params: result.params });
      return;
    }
    setName(null);
    setFailure(null);
    // The field unmounts with focus in it; the save item takes it back for a keyboard user.
    requestAnimationFrame(focusSaveItem);
  };
  const submitRename = () => {
    if (!renaming) return;
    const result = useEditorStore.getState().renameCamera(renaming.id, renaming.value);
    if (!result.ok) {
      setFailure({ key: result.reason, params: result.params });
      return;
    }
    resetRow();
  };
  const failureText = failure && (
    <p id={errorId} role="alert" className="px-3 pb-1 text-xs text-red-700">
      {t(failure.key, failure.params)}
    </p>
  );

  return (
    <>
      <MenuSeparator />
      {enabled && (
        <div ref={saveItem}>
          {name === null ? (
            <>
              <MenuItem
                icon={<Plus className="size-4" aria-hidden />}
                disabled={blocked !== null}
                describedBy={blocked ? reasonId : undefined}
                onClick={() => {
                  resetRow();
                  setName(nextCameraName(cameras, (n) => t('editor.cameras.defaultName', { n })));
                }}
              >
                {t('editor.cameras.save')}
              </MenuItem>
              {blocked && (
                <p id={reasonId} className="px-3 pb-1 text-xs text-ink-600">
                  {t(blocked, { max: SAVED_CAMERAS_MAX })}
                </p>
              )}
            </>
          ) : (
            <div role="group" aria-label={t('editor.cameras.save')} className="px-1 py-1">
              <div className="flex items-center gap-1.5">
                <input
                  autoFocus
                  aria-label={t('editor.cameras.nameLabel')}
                  aria-invalid={failure !== null}
                  aria-describedby={failure ? errorId : undefined}
                  className={inputClass}
                  maxLength={SAVED_CAMERA_NAME_MAX}
                  value={name}
                  onChange={(e) => {
                    setName(e.target.value);
                    setFailure(null);
                  }}
                  onFocus={(e) => e.target.select()}
                  onKeyDown={(e) =>
                    fieldKeys(e, submitSave, () => {
                      setName(null);
                      setFailure(null);
                      requestAnimationFrame(focusSaveItem);
                    })
                  }
                />
                <button type="button" className={cn(smallButton, 'bg-ink-950 text-white hover:bg-ink-800')} onClick={submitSave}>
                  {t('editor.cameras.confirmSave')}
                </button>
              </div>
              {failureText}
            </div>
          )}
        </div>
      )}
      {cameras.length > 0 && (
        <div role="group" aria-labelledby={`${ids}-list`}>
          <p id={`${ids}-list`} className="px-3 pb-1 pt-2 text-xs font-medium text-ink-600">
            {t('editor.cameras.listLabel')}
          </p>
          {cameras.map((camera) => {
            const open = rowOpen === camera.id;
            if (renaming?.id === camera.id)
              return (
                <div key={camera.id} role="group" aria-label={t('editor.cameras.rename')} className="px-1 py-1">
                  <div className="flex items-center gap-1.5">
                    <input
                      autoFocus
                      aria-label={t('editor.cameras.nameLabel')}
                      aria-invalid={failure !== null}
                      aria-describedby={failure ? errorId : undefined}
                      className={inputClass}
                      maxLength={SAVED_CAMERA_NAME_MAX}
                      value={renaming.value}
                      onChange={(e) => {
                        setRenaming({ id: camera.id, value: e.target.value });
                        setFailure(null);
                      }}
                      onFocus={(e) => e.target.select()}
                      onKeyDown={(e) => fieldKeys(e, submitRename, resetRow)}
                    />
                    <button type="button" className={cn(smallButton, 'bg-ink-950 text-white hover:bg-ink-800')} onClick={submitRename}>
                      {t('editor.cameras.confirmRename')}
                    </button>
                  </div>
                  {failureText}
                </div>
              );
            return (
              <div key={camera.id}>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    role="menuitem"
                    tabIndex={-1}
                    title={camera.name}
                    className={cn(rowButton, 'min-w-0 flex-1')}
                    onClick={() => {
                      const result = useEditorStore.getState().restoreCamera(camera.id);
                      if (!result.ok) {
                        setFailure({ key: result.reason, params: result.params });
                        setRowOpen(camera.id);
                        return;
                      }
                      close();
                    }}
                  >
                    <Camera className="mr-2.5 size-4 shrink-0 text-ink-500" aria-hidden />
                    <span className="truncate">{camera.name}</span>
                  </button>
                  {!locked && (
                    <button
                      type="button"
                      role="menuitem"
                      tabIndex={-1}
                      aria-label={t('editor.cameras.more', { name: camera.name })}
                      aria-expanded={open}
                      className={cn(rowButton, 'shrink-0 px-2.5', open && 'bg-ink-100')}
                      onClick={() => {
                        const next = open ? null : camera.id;
                        resetRow();
                        setRowOpen(next);
                      }}
                    >
                      <MoreHorizontal className="size-4" aria-hidden />
                    </button>
                  )}
                </div>
                {open && confirming !== camera.id && (
                  <div>
                    {enabled && !locked && (
                      <button
                        type="button"
                        role="menuitem"
                        tabIndex={-1}
                        className={cn(actionRow, 'text-ink-950')}
                        onClick={() => {
                          setFailure(null);
                          setRenaming({ id: camera.id, value: camera.name });
                        }}
                      >
                        <Pencil className="size-4 shrink-0 text-ink-500" aria-hidden />
                        <span className="min-w-0 truncate">{t('editor.cameras.rename')}</span>
                      </button>
                    )}
                    {!locked && (
                      <button
                        type="button"
                        role="menuitem"
                        tabIndex={-1}
                        className={cn(actionRow, 'text-red-700')}
                        onClick={() => {
                          setFailure(null);
                          setConfirming(camera.id);
                        }}
                      >
                        <Trash2 className="size-4 shrink-0" aria-hidden />
                        <span className="min-w-0 truncate">{t('editor.cameras.delete')}</span>
                      </button>
                    )}
                  </div>
                )}
                {confirming === camera.id && (
                  <div role="group" aria-label={t('editor.cameras.deleteConfirm', { name: camera.name })} className="flex items-center gap-1 pl-3">
                    <span className="min-w-0 flex-1 truncate text-xs text-ink-700">
                      {t('editor.cameras.deleteConfirm', { name: camera.name })}
                    </span>
                    <button
                      type="button"
                      role="menuitem"
                      tabIndex={-1}
                      className={cn(smallButton, 'bg-red-700 text-white hover:bg-red-800')}
                      onClick={() => {
                        const result = useEditorStore.getState().deleteCamera(camera.id);
                        if (!result.ok) setFailure({ key: result.reason, params: result.params });
                        else resetRow();
                      }}
                    >
                      {t('editor.cameras.delete')}
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      tabIndex={-1}
                      className={cn(smallButton, 'text-ink-950 hover:bg-ink-100')}
                      onClick={resetRow}
                    >
                      {t('editor.cameras.cancel')}
                    </button>
                  </div>
                )}
                {open && failure && !renaming && failureText}
              </div>
            );
          })}
        </div>
      )}
      {cameras.length > 0 && <ScrollCue />}
    </>
  );
}

/**
 * S1-01 polish: the menu panel scrolls as a whole when the saved cameras do not fit (a phone, many cameras). It opens at its top,
 * so what is cut off is at the bottom: a fade over the bottom edge says so until the panel is scrolled to its end. Sticky inside the
 * panel (its scroll container), decorative only.
 */
/** Hidden content below the fold, in CSS px, before the fade shows (under half a menu row). */
const SCROLL_CUE_MIN_PX = 16;

function ScrollCue() {
  const ref = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState(false);
  useEffect(() => {
    const panel = ref.current?.closest<HTMLElement>('[role="menu"]');
    if (!panel) return;
    // Only a real cut-off counts: a few pixels of the panel's bottom padding below the fold would dim a fully visible row.
    const update = () => setMore(panel.scrollHeight - panel.clientHeight - panel.scrollTop > SCROLL_CUE_MIN_PX);
    update();
    panel.addEventListener('scroll', update, { passive: true });
    const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update);
    resize?.observe(panel);
    // Rows open and close inside the panel (the "…" actions, a rename field): its content height changes without a resize of it.
    const mutation = typeof MutationObserver === 'undefined' ? null : new MutationObserver(update);
    mutation?.observe(panel, { childList: true, subtree: true });
    return () => {
      panel.removeEventListener('scroll', update);
      resize?.disconnect();
      mutation?.disconnect();
    };
  }, []);
  return (
    <div
      ref={ref}
      aria-hidden
      data-testid="camera-menu-scroll-cue"
      data-more={more ? 'true' : 'false'}
      className={cn(
        'pointer-events-none sticky -bottom-2 -mx-2 -mt-8 h-8 bg-linear-to-t from-ink-50 from-25% to-transparent transition-opacity duration-150 motion-reduce:transition-none',
        more ? 'opacity-100' : 'opacity-0',
      )}
    />
  );
}

/** Puts the camera (or the plan zoom) of the current view back to its starting framing. */
export function ResetViewButton() {
  const { t } = useTranslation();
  const requestCamera = useEditorStore((s) => s.requestCamera);
  return (
    <Fab label={t('editor.resetView')} onClick={() => requestCamera('reset')}>
      <RotateCcw className="size-5" aria-hidden />
    </Fab>
  );
}
