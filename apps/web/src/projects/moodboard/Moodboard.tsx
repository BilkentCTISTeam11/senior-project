import { ChevronLeft, ChevronRight, Pencil, Plus, Trash2 } from 'lucide-react';
import { type MouseEvent, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useMe } from '../../auth/auth.api';
import { isApiError } from '../../api/client';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { showToast } from '../../components/ui/Toast';
import { cn } from '../../lib/cn';
import { toErrorText } from '../../lib/errorText';
import type { ProjectDetail } from '../projects.api';
import { answerLost, isGone, MAX_PHOTOS, MAX_TILES, useDeleteTile, useTileOrder } from './moodboard.api';
import { type BoardTile, MoodboardGrid, Palette, tileName } from './MoodboardGrid';
import { confirmOnce, useNotices } from './notices';
import { CataloguePicker, ExternalPicker } from './Pickers';
import { PicturePanel, Progress } from './PicturePanel';
import { factsOf, useBoardFacts } from './tileFacts';
import { AddForm, DeleteQuestion, EditForm } from './TileForms';
import { usePictures } from './usePictures';

const SCOPE = 'projects.moodboard';
const ADDS = ['PRODUCT', 'MATERIAL', 'EXTERNAL', 'PHOTO', 'COLOR', 'NOTE'] as const;
type Add = (typeof ADDS)[number];
const isAdd = (open: string | null): open is Add => ADDS.includes(open as Add);
/** A finger does not hit the same pixel twice; a button is 44 px. */
const SAME_SPOT_PX = 22;
const SAME_PRESS_MS = 1000;

/** What takes the focus stops clear of the bars at the top and, on a phone, at the bottom of the page. */
const CLEAR_OF_BARS = '[&_button]:scroll-my-24 [&_input]:scroll-my-24 [&_select]:scroll-my-24 [&_textarea]:scroll-my-24';
const tileButton = 'h-11 min-w-11 px-0 aria-disabled:cursor-not-allowed aria-disabled:text-ink-300 aria-disabled:hover:bg-transparent';

/** PRO-V1-24 (docs/tasks/pro/PRO-V1-24-moodboard.md section 10): the designer's board. While the feature is off its tiles can only be deleted. */
export function Moodboard({ project }: { project: ProjectDetail }) {
  const { t } = useTranslation();
  const editable = project.features?.moodboard === true;
  const me = useMe();
  // As in ExternalProductsCard: when the plan cannot be read the buttons stay, and the server decides.
  const mayAdd = me.data ? me.data.entitlements.proTools === true : me.isError;
  const { notice, tell, toast, clear: clearNotice, onQuestion } = useNotices();
  const [moved, setMoved] = useState<{ id: string; step: number; place: number; pointer: boolean; times: number } | null>(null);
  const { board, tiles, move, flush } = useTileOrder(project.id, (error) => {
    setMoved(null);
    if (answerLost(error)) tell(t(`${SCOPE}.orderLost`));
    else if (isApiError(error) && error.code === 'MOODBOARD_CHANGED') tell(t(`${SCOPE}.errors.MOODBOARD_CHANGED`));
    else tell(t(`${SCOPE}.orderFailed`, { reason: toErrorText(t, error, SCOPE) }));
  });
  const latest = useRef(tiles);
  useEffect(() => {
    latest.current = tiles;
  });
  /** A tile by its name and the place it has now: an answer may come after other moves. */
  const placed = (id: string, name: string) => {
    const at = latest.current?.findIndex((i) => i.id === id) ?? -1;
    return at < 0 ? name : t(`${SCOPE}.placed`, { name, place: at + 1 });
  };
  const facts = useBoardFacts(project.id, tiles ?? [], project.features?.externalProducts === true);
  const erase = useDeleteTile(project.id);
  /** The open form: a kind that is being added, or the id of a tile. Counted, because an answer may only close the form it belongs to. */
  const [form, setForm] = useState<{ what: string; n: number } | null>(null);
  const current = useRef<typeof form>(null);
  const forms = useRef(0);
  useEffect(() => () => { current.current = null; }, []); // a page that was left has no open form
  const put = (next: typeof form) => {
    current.current = next;
    setForm(next);
  };
  const pictures = usePictures(project.id, tiles ?? [], flush, (allAdded) => {
    if (current.current?.what === 'PHOTO') return; // the panel says it
    if (allAdded) confirmOnce(t(`${SCOPE}.added`));
    else tell(t(`${SCOPE}.pictures.unfinished`));
  });
  const open = form?.what ?? null;
  const root = useRef<HTMLDivElement>(null);
  /** Where the focus goes once a form has closed; the board itself when that place is gone or turned off. */
  const returnTo = useRef<string | null>(null);
  useEffect(() => {
    if (open !== null || returnTo.current === null) return;
    const opener = root.current?.querySelector<HTMLButtonElement>(`[data-opens="${returnTo.current}"]`);
    (opener && !opener.disabled ? opener : root.current)?.focus();
    returnTo.current = null;
  }, [open]);

  const nowAt = (move: { id: string; step: number; place: number; pointer: boolean }) => setMoved((before) => ({ ...move, times: (before?.times ?? 0) + 1 }));
  // React keeps the focus on a button that moves with its tile. After a second press at the same spot it is on the tile that is there now.
  useLayoutEffect(() => {
    if (moved?.step) root.current?.querySelector<HTMLElement>(`[data-moves="${moved.id}:${moved.step}"]`)?.focus({ preventScroll: moved.pointer });
  }, [moved]);
  const lastPress = useRef<{ id: string; step: number; x: number; y: number; at: number } | null>(null);

  const openIsGone = open !== null && !isAdd(open) && tiles !== undefined && !tiles.some((i) => i.id === open) && erase.variables !== open;
  const told = useRef(toast);
  useEffect(() => {
    told.current = toast;
  });
  useEffect(() => {
    if (!openIsGone) return;
    told.current(t(`${SCOPE}.gone`));
    if (document.activeElement === document.body) root.current?.focus({ preventScroll: true }); // it was in the form
  }, [openIsGone, t]);

  if (board.isPending) return <p className="text-ink-500">{t('common.loading')}</p>;
  if (board.isError && isGone(board.error)) return <Alert tone="danger">{t('projects.errors.NOT_FOUND')}</Alert>;
  if (!tiles)
    return (
      <Alert tone="danger">
        {t(`${SCOPE}.loadFailed`)}
        <Button size="sm" variant="secondary" className="ml-2 h-11" onClick={() => void board.refetch()}>{t('projects.retry')}</Button>
      </Alert>
    );

  const close = (focus: string) => {
    returnTo.current = focus;
    put(null);
  };
  const isOpen = (n: number) => current.current?.n === n;
  const show = (what: string) => {
    clearNotice();
    erase.reset();
    put({ what, n: ++forms.current });
  };
  const press = (e: MouseEvent, tileId: string, step: 1 | -1) => {
    // The tile moves away from under the pointer: a second press at the same spot means the same tile, not the one that is there now.
    const last = lastPress.current;
    const pointer = e.detail > 0;
    const again =
      pointer && last?.step === step && e.timeStamp - last.at < SAME_PRESS_MS && Math.abs(e.clientX - last.x) <= SAME_SPOT_PX && Math.abs(e.clientY - last.y) <= SAME_SPOT_PX;
    const id = again ? last.id : tileId;
    lastPress.current = pointer ? { id, step, x: e.clientX, y: e.clientY, at: e.timeStamp } : null;
    clearNotice();
    const place = move(id, (from) => from + step);
    if (place !== null) nowAt({ id, step, place, pointer });
  };
  /** A failed write whose form was left; while it is open the form says it. */
  const tellFailed = (what: 'add' | 'save' | 'delete', error: unknown, name: string, reason?: string) =>
    tell(!reason && answerLost(error) ? t(`${SCOPE}.lost.${what}`, { name }) : t(`${SCOPE}.failed.${what}`, { name, reason: reason ?? toErrorText(t, error, SCOPE) }));
  const remove = (id: string, name: string, n: number) => {
    const at = tiles.findIndex((i) => i.id === id);
    const next = (tiles[at + 1] ?? tiles[at - 1])?.id ?? ADDS[0];
    const closeOwn = () => {
      if (isOpen(n)) close(next);
    };
    flush();
    // `mutateAsync`: the callbacks of `mutate` do not run once the tile is gone.
    void erase.mutateAsync(id).then(closeOwn, (error: unknown) => {
      if (answerLost(error)) {
        tellFailed('delete', error, name);
        closeOwn();
      } else if (!isOpen(n)) tellFailed('delete', error, placed(id, name));
    });
  };

  const count = tiles.length;
  const full = count >= MAX_TILES;
  const noPhotos = !full && tiles.filter((i) => i.kind === 'PHOTO').length >= MAX_PHOTOS;
  const items: BoardTile[] = tiles.map((tile) => ({ tile, facts: factsOf(tile, facts), remark: pictures.remarks.get(tile.id) }));
  const adds = ADDS.filter((kind) => kind !== 'EXTERNAL' || project.features?.externalProducts === true);
  /** The list of the files stands in the panel, so that can be opened as long as there is one. */
  const closed = (kind: Add) => (kind === 'PHOTO' ? (full || noPhotos) && pictures.pictures.length === 0 : full);

  const actions = ({ tile, facts: known }: BoardTile, at: number) => {
    const name = tileName(t, tile, known);
    const label = (what: string) => t(`${SCOPE}.actions.${what}`, { name, place: at + 1 });
    if (!editable)
      return (
        <Button size="sm" variant="ghost" className={tileButton} data-opens={tile.id} aria-label={label('delete')} onClick={() => show(tile.id)}>
          <Trash2 className="size-4" aria-hidden />
        </Button>
      );
    return (
      <>
        <div className="flex">
          <Button size="sm" variant="ghost" className={tileButton} data-moves={`${tile.id}:-1`} aria-disabled={at === 0} aria-label={label('earlier')} title={t(`${SCOPE}.earlier`)} onClick={(e) => press(e, tile.id, -1)}>
            <ChevronLeft className="size-5" aria-hidden />
          </Button>
          <Button size="sm" variant="ghost" className={tileButton} data-moves={`${tile.id}:1`} aria-disabled={at === count - 1} aria-label={label('later')} title={t(`${SCOPE}.later`)} onClick={(e) => press(e, tile.id, 1)}>
            <ChevronRight className="size-5" aria-hidden />
          </Button>
        </div>
        <Button size="sm" variant="ghost" className={tileButton} data-opens={tile.id} aria-expanded={open === tile.id} aria-label={label('edit')} title={t(`${SCOPE}.edit`)} onClick={() => (open === tile.id ? close(tile.id) : show(tile.id))}>
          <Pencil className="size-4" aria-hidden />
        </Button>
      </>
    );
  };
  const below = (item: BoardTile, at: number) => {
    const { tile } = item;
    if (form?.what !== tile.id) return null;
    const { n } = form;
    const name = tileName(t, tile, item.facts);
    return (
      <li className="col-span-full">
        {editable ? (
          <EditForm
            key={n}
            projectId={project.id}
            item={item}
            product={item.facts.slug && tile.productId ? facts.products.get(tile.productId) : undefined}
            place={at}
            count={count}
            beforeWrite={flush}
            onQuestion={onQuestion}
            remove={{ run: () => remove(tile.id, name, n), isPending: erase.isPending, isPaused: erase.isPaused, error: erase.error, reset: erase.reset }}
            onMove={(to) => {
              const place = move(tile.id, () => to);
              flush();
              if (place !== null) nowAt({ id: tile.id, step: 0, place, pointer: false });
            }}
            onSaved={() => {
              if (isOpen(n)) close(tile.id);
              showToast(t('projects.saved'));
            }}
            onFailed={(error) => {
              if (!isOpen(n)) return tellFailed('save', error, placed(tile.id, name));
              if (!isGone(error)) return;
              tell(t(`${SCOPE}.gone`));
              close('');
            }}
            onCancel={() => close(tile.id)}
          />
        ) : (
          <DeleteQuestion
            key={n}
            projectId={project.id}
            tile={tile}
            name={t(`${SCOPE}.placed`, { name, place: at + 1 })}
            erase={erase}
            onYes={() => remove(tile.id, name, n)}
            onNo={() => close(tile.id)}
            onQuestion={onQuestion}
          />
        )}
      </li>
    );
  };

  /** The pickers and the pictures: a box with its name and a button to close it. */
  const panel = (kind: Add, n: number) => {
    if (kind === 'COLOR' || kind === 'NOTE') return null;
    const picker = {
      projectId: project.id,
      tiles,
      full,
      beforeWrite: flush,
      onFailed: (error: unknown, name: string, reason?: string) => tellFailed('add', error, name, reason),
    };
    return (
      <section
        key={n}
        aria-label={t(`${SCOPE}.add.${kind}`)}
        tabIndex={-1}
        className="space-y-3 rounded-xl border border-ink-200 bg-white p-3 outline-none"
        onKeyDown={(e) => {
          if (e.key === 'Escape') close(kind);
        }}
      >
        <div className="flex items-center justify-between gap-3">
          <h2 className="font-semibold">{t(`${SCOPE}.add.${kind}`)}</h2>
          <Button type="button" size="sm" variant="ghost" className="h-11" onClick={() => close(kind)}>{t('common.close')}</Button>
        </div>
        {kind === 'PHOTO' ? <PicturePanel pictures={pictures} full={full || noPhotos} /> : kind === 'EXTERNAL' ? <ExternalPicker {...picker} /> : <CataloguePicker kind={kind} {...picker} />}
      </section>
    );
  };

  return (
    <div ref={root} role="group" aria-label={t(`${SCOPE}.title`)} tabIndex={-1} className={cn('space-y-4 outline-none', CLEAR_OF_BARS)}>
      {!editable && <Alert>{t(`${SCOPE}.off`)}</Alert>}
      {count === 0 && !(form && isAdd(form.what)) && <p className="text-sm text-ink-500">{t(`${SCOPE}.empty`)}</p>}
      {editable && (
        <div className="space-y-3">
          {!board.isPending && mayAdd && !isAdd(open) && (
            <div className="flex flex-wrap gap-2">
              {adds.map((kind) => (
                <Button key={kind} variant="secondary" data-opens={kind} disabled={closed(kind)} onClick={() => show(kind)}>
                  <Plus className="size-4" aria-hidden />
                  {t(`${SCOPE}.add.${kind}`)}
                </Button>
              ))}
            </div>
          )}
          {open !== 'PHOTO' && (pictures.sending || pictures.pictures.some((p) => p.state !== 'added')) && <Progress pictures={pictures} />}
          {form && isAdd(form.what) && panel(form.what, form.n)}
          {form && (form.what === 'COLOR' || form.what === 'NOTE') && (
            <AddForm
              key={form.n}
              projectId={project.id}
              kind={form.what}
              full={full}
              beforeWrite={flush}
              onAdded={() => {
                if (isOpen(form.n)) close(form.what);
                confirmOnce(t(`${SCOPE}.added`));
              }}
              onFailed={(error, name) => {
                if (!isOpen(form.n)) tellFailed('add', error, name);
              }}
              onCancel={() => close(form.what)}
            />
          )}
          {me.data?.entitlements.proTools === false && (
            <p className="text-sm text-ink-500">
              {t(`${SCOPE}.errors.FEATURE_NOT_IN_PLAN`)} <Link to="/plans" className="underline">{t('projects.seePlans')}</Link>
            </p>
          )}
          <p className="text-sm text-ink-500">
            {t(`${SCOPE}.count`, { count, max: MAX_TILES })}
            {full && ` · ${t(`${SCOPE}.errors.MOODBOARD_LIMIT`)}`}
            {noPhotos && ` · ${t(`${SCOPE}.errors.MOODBOARD_PHOTO_LIMIT`)}`}
          </p>
        </div>
      )}
      {(notice || openIsGone) && (
        <Alert tone="warning" quiet>
          {notice ?? t(`${SCOPE}.gone`)}
          <Button
            size="sm"
            variant="secondary"
            className="ml-2 h-11"
            onClick={() => {
              clearNotice();
              if (openIsGone) close('');
              else root.current?.focus({ preventScroll: true });
            }}
          >
            {t('common.close')}
          </Button>
        </Alert>
      )}
      {board.isError && (
        <Alert tone="warning">
          {t(`${SCOPE}.refreshFailed`)}
          <Button size="sm" variant="secondary" className="ml-2 h-11" onClick={() => void board.refetch()}>{t('projects.retry')}</Button>
        </Alert>
      )}
      {facts.status === 'failed' && (
        <Alert tone="warning">
          {t(`${SCOPE}.factsFailed`)}
          <Button size="sm" variant="secondary" className="ml-2 h-11" onClick={facts.retry}>{t('projects.retry')}</Button>
        </Alert>
      )}
      {facts.externalFailed && (
        <Alert tone="warning">
          {t(`${SCOPE}.externalFailed`)}
          <Button size="sm" variant="secondary" className="ml-2 h-11" onClick={facts.retryExternal}>{t('projects.retry')}</Button>
        </Alert>
      )}
      <Palette tiles={tiles} />
      {/* Keyed: the same words for another card are a new text, and are said again. */}
      <p role="status" className="sr-only">{moved && <span key={moved.times}>{t(`${SCOPE}.movedTo`, { place: moved.place + 1 })}</span>}</p>
      {count > 0 && <MoodboardGrid tiles={items} label={t(`${SCOPE}.tiles`)} framed={open} actions={actions} below={below} />}
    </div>
  );
}
