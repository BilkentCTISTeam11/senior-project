import { useQueryClient } from '@tanstack/react-query';
import { type RefObject, useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { SceneDocumentSchema } from '@keyif/scene-schema';
import { api, isApiError } from '../../api/client';
import { showToast } from '../../components/ui/Toast';
import { toErrorText } from '../../lib/errorText';
import { putDesign, type DesignWithEvaluation } from '../editor.api';
import { useEditorStore } from '../editor.store';
import { blockedSaveReason } from '../issues';
import { placedProductName } from '../placedProductName';
import { writePendingEntries } from '../pendingPlacements';
import { showsRoom, takeOwnRewrite, takeRoom } from '../refreshRoom';
import { roomSaveRuns } from '../roomSaves';
import { sameContent, type SavedContent } from '../savedContent';
import { createSaveRepairs } from '../saveRepairs';
import type { RoomView } from '../../rooms/rooms.api';
import { deleteDesign, duplicateDesign, fetchDesignHead, type DesignHead } from './designs.api';
import { gestureRuns, unfinishedWork } from './openWork';
import { listenVersionCheck } from './versionCheck';

/** The open design has a newer version on the server and the work here cannot simply be saved. */
export interface DesignConflict {
  /** What runs now; the buttons wait for it. */
  busy: 'copy' | 'open' | 'replace' | null;
  error: string | null;
  /** The copy was refused by the plan's limit: only then the other version may be replaced. */
  copyRefused: boolean;
  /** The version the person is asked about before it is replaced. */
  replacing: DesignHead | null;
}
const OPENED: DesignConflict = { busy: null, error: null, copyRefused: false, replacing: null };

export interface DesignSave {
  autosave?: boolean;
  noNavigate?: boolean;
  /** GENEL-15: the other device's version the person chose to replace; the save carries it as its base. */
  overwrite?: number;
}

interface SyncInput {
  designId: string | undefined;
  /** The route's design is in the store and can be edited. */
  loaded: boolean;
  /** When the design was read or saved last (react-query). */
  readAt: number | undefined;
  saving: boolean;
  /** The route's design id, read fresh. */
  routeId: RefObject<string | undefined>;
  /** Reads what the scene needs and returns the step that puts the design into the store. */
  prepareLoad: (design: DesignWithEvaluation, room: RoomView) => Promise<() => void>;
  save: RefObject<(options: DesignSave) => Promise<{ message: string | null }>>;
}

/** Focus, visibility and network events come together; one check answers them all. */
const CHECK_GAP_MS = 1000;
/** An opened design that was read longer ago than this came from the page's cache. */
const FRESH_MS = 5000;
const NAME_MAX = 80;
const TOAST_MS = 6000;

const store = () => useEditorStore.getState();
/** False for no answer, or one from a proxy: the server may have done it all the same. */
const answered = (error: unknown) => isApiError(error) && error.statusCode < 500;
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const readRoom = (roomId: string) => api<RoomView>(`/rooms/${roomId}`);

/** Work that a load would throw away: the scene, and what is still being filled in and is not in the scene yet. */
const hasWork = (): boolean => store().dirty || Boolean(store().runSteps) || unfinishedWork();

/**
 * GENEL-15: keeps the open design in step with the server. A version saved elsewhere is loaded when nothing is unsaved here; otherwise it
 * is a conflict and the person chooses. Nothing is overwritten or thrown away without that choice.
 */
export function useDesignSync(input: SyncInput) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { designId, loaded, readAt } = input;
  const [conflict, setConflict] = useState<DesignConflict | null>(null);
  const current = useRef<DesignConflict | null>(null);
  const latest = useRef(input);
  const mounted = useRef(false);
  const checking = useRef(false);
  const checkedAt = useRef(0);
  /** A check that could not run (a drag, a save, …): looks every half second, here only, whether that is over. */
  const waiting = useRef<number | undefined>(undefined);
  const runCheck = useRef<() => void>(() => undefined);
  /** The saves from the version `base` that got no answer: the server may hold one of them all the same. */
  const unanswered = useRef<{ designId: string; base: number; at: number; sent: SavedContent[] } | null>(null);
  useEffect(() => {
    latest.current = input;
  });
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      window.clearInterval(waiting.current);
    };
  }, []);

  const put = useCallback((next: DesignConflict | null) => {
    current.current = next;
    setConflict(next);
  }, []);
  const patch = useCallback((change: Partial<DesignConflict>) => current.current && put({ ...current.current, ...change }), [put]);
  /** A new conflict, or the same one with a newer version: every answer given so far is void. */
  const open = useCallback(() => put({ ...OPENED, copyRefused: current.current?.copyRefused ?? false }), [put]);
  const isOpen = useCallback(() => current.current !== null, []);
  const close = useCallback(() => put(null), [put]);
  // Another design is shown (the page stays mounted): the conflict was about the old one.
  const shownId = useRef(designId);
  useEffect(() => {
    if (shownId.current === designId) return;
    shownId.current = designId;
    put(null);
    window.clearInterval(waiting.current);
    unanswered.current = null;
  }, [designId, put]);

  /** True while the design may not be replaced or judged: a gesture, a save, an AI request, a room or opening save, or another design. */
  const isBusy = useCallback(() => {
    const s = store();
    return !s.scene || s.readOnly || s.designId !== latest.current.routeId.current || latest.current.saving || current.current?.busy != null ||
      gestureRuns() || s.aiPhase !== 'idle' || s.roomSavePending || s.autosaveHold > 0 ||
      s.structureMove !== null || s.openingRemoveRequest !== null || roomSaveRuns(qc);
  }, [qc]);
  const checkLater = useCallback(() => {
    window.clearInterval(waiting.current);
    waiting.current = window.setInterval(() => {
      if (isBusy()) return;
      window.clearInterval(waiting.current);
      checkedAt.current = 0;
      runCheck.current();
    }, 500);
  }, [isBusy]);

  /**
   * True when the server's version is a save that got no answer here, or a rewrite by a room save of this editor: the editor goes on from it. The stored scene must equal one that
   * was sent (read through the same schema, which fills in defaults).
   */
  const takeOwnSave = useCallback(async (id: string, version: number | null): Promise<boolean> => {
    if (takeOwnRewrite(id, version)) return true;
    const mine = unanswered.current;
    if (!mine || mine.designId !== id || version !== mine.base + 1) return false;
    const design = await api<DesignWithEvaluation>(`/designs/${id}`).catch(() => null);
    if (design?.version !== version) return false;
    const held = mine.sent.find(({ scene, name }) => name === design.name && sameContent(SceneDocumentSchema.safeParse(scene).data, design.scene));
    if (!held || store().designId !== id || store().version !== mine.at) return false;
    unanswered.current = null;
    store().markSaved(version, design.scene, held, id);
    return true;
  }, []);

  /** A save ended without an answer (`null`: one was answered, the older ones do not matter any more). */
  const noteUnanswered = useCallback((save: ({ designId: string; base: number } & SavedContent) | null) => {
    if (!save) {
      unanswered.current = null;
      return;
    }
    const { designId: id, base, scene, name } = save;
    const before = unanswered.current?.designId === id && unanswered.current.base === base ? unanswered.current.sent : [];
    unanswered.current = { designId: id, base, at: store().version, sent: [...before, { scene, name }].slice(-5) };
  }, []);

  /** Loads the server's design and room in place. False when it was not done: another design is open, or (without `discard`) work or a gesture began. */
  const reload = useCallback(async (id: string, roomId: string, discard: boolean): Promise<boolean> => {
    const [design, room] = await Promise.all([api<DesignWithEvaluation>(`/designs/${id}`), readRoom(roomId)]);
    const apply = await latest.current.prepareLoad(design, room);
    if (!mounted.current || store().designId !== id || latest.current.routeId.current !== id) return false;
    if (!discard) {
      if (isBusy()) {
        checkLater();
        return false;
      }
      if (hasWork()) {
        open();
        return false;
      }
    }
    qc.setQueryData(['design', id], design);
    qc.setQueryData(['room', roomId], room);
    store().openSheet(null);
    apply();
    put(null);
    return true;
  }, [checkLater, isBusy, open, put, qc]);

  /** A room save of this editor was answered while this answer was on its way. */
  const isOlder = useCallback((roomId: string, room: RoomView): boolean => {
    const known = qc.getQueryData<RoomView>(['room', roomId]);
    return known !== undefined && Date.parse(room.updatedAt) < Date.parse(known.updatedAt);
  }, [qc]);
  /**
   * Takes a room that was changed elsewhere, so that the scene is fitted to it before it is saved. Compared with the room the editor shows,
   * not with the page cache: the next door save sends the list shown here.
   */
  const takeNewerRoom = useCallback((roomId: string, room: RoomView): boolean => {
    if (isOlder(roomId, room)) return false;
    if (showsRoom(room.document)) {
      qc.setQueryData(['room', roomId], room);
      return false;
    }
    takeRoom(qc, roomId, room);
    return true;
  }, [isOlder, qc]);

  const check = useCallback(async () => {
    if (current.current || checking.current) return;
    if (isBusy()) return checkLater();
    if (Date.now() - checkedAt.current < CHECK_GAP_MS) return;
    const { designId: id, roomId, version } = store();
    if (!id || !roomId) return;
    checking.current = true;
    try {
      const [head, room] = await Promise.all([fetchDesignHead(roomId, id), readRoom(roomId)]);
      // The answer is about `id` at `version`: another design, or a save that landed meanwhile, makes it worthless.
      if (!mounted.current || store().designId !== id || latest.current.routeId.current !== id || store().version !== version) return;
      if (isBusy()) return checkLater();
      if (head && head.version > version) {
        if (await takeOwnSave(id, head.version)) return;
        if (store().designId !== id || latest.current.routeId.current !== id || current.current) return;
        if (hasWork()) open();
        else if (await reload(id, roomId, false)) showToast(t('editor.conflictNotice.designTaken'), TOAST_MS);
        return;
      }
      // Renamed in the list, which gives no new version: without this the next save would write the old name back.
      const { savedContent, name } = store();
      if (head && savedContent && name === savedContent.name && head.name !== name)
        useEditorStore.setState({ name: head.name, savedContent: { ...savedContent, name: head.name } });
      if (hasWork()) {
        // The room form keeps what was typed and has its own answer to a room that changed.
        if (store().sheet !== 'room' && takeNewerRoom(roomId, room)) showToast(t('editor.conflictNotice.roomTaken'), TOAST_MS);
      } else if (!isOlder(roomId, room) && !showsRoom(room.document)) {
        // Design and room together: taking only the room would mark the design unsaved and write a version nobody asked for.
        if (await reload(id, roomId, false)) showToast(t('editor.conflictNotice.roomTaken'), TOAST_MS);
      } else takeNewerRoom(roomId, room);
    } catch {
      // Offline or a server error: the next return, or the next save, asks again.
    } finally {
      checking.current = false;
      checkedAt.current = Date.now();
    }
  }, [checkLater, isBusy, isOlder, open, reload, t, takeNewerRoom, takeOwnSave]);
  useEffect(() => {
    runCheck.current = () => void check();
  });

  // The tab or the phone comes back; or it goes away, and unsaved work is saved at once (a phone may end the page without any event).
  useEffect(() => {
    if (!loaded) return;
    const back = () => void check();
    const visibility = () => {
      if (document.visibilityState === 'visible') return back();
      if (store().dirty && !current.current) void latest.current.save.current({ autosave: true });
    };
    window.addEventListener('focus', back);
    window.addEventListener('online', back);
    document.addEventListener('visibilitychange', visibility);
    const stop = listenVersionCheck(() => {
      checkedAt.current = 0;
      back();
    });
    return () => {
      window.removeEventListener('focus', back);
      window.removeEventListener('online', back);
      document.removeEventListener('visibilitychange', visibility);
      stop();
    };
  }, [loaded, check]);
  // Opened from the page's own cache, or shown again after another page: it may be old.
  useEffect(() => {
    if (!loaded || !readAt || Date.now() - readAt <= FRESH_MS) return;
    const timer = setTimeout(() => void check());
    return () => clearTimeout(timer);
    // Only when the design is shown, not after every save.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded, designId]);
  /** The text of a refused save, with the reason of a blocked placement. */
  const refusal = (error: unknown): string =>
    isApiError(error) && error.code === 'PLACEMENT_BLOCKED'
      ? t('editor.blockedSave', { reason: blockedSaveReason(t, error.details, placedProductName) ?? t('apiErrors.PLACEMENT_BLOCKED') })
      : toErrorText(t, error);

  /** Why a choice cannot be carried out now, shown in the notice; true when it cannot. */
  const refused = (copying = false): boolean => {
    if (!current.current || current.current.busy !== null) return true;
    const reason = isBusy() ? 'wait' : copying && unfinishedWork() ? 'unfinished' : null;
    if (reason) patch({ error: t(`editor.conflictNotice.${reason}`) });
    return reason !== null;
  };

  const keepAsCopy = async () => {
    const { designId: id, roomId } = store();
    if (refused(true) || !id || !roomId) return;
    patch({ busy: 'copy', error: null, replacing: null });
    let copy: { id: string; name: string } | null = null;
    let asked = false;
    try {
      takeNewerRoom(roomId, await readRoom(roomId));
      asked = true;
      const created = await duplicateDesign(id);
      copy = created;
      let { version } = created;
      const repair = createSaveRepairs();
      for (;;) {
        store().flushRunSteps();
        const { scene, name, designId: held } = store();
        if (held !== id || !scene) throw new Error('left'); // another design was opened: nothing of it goes onto this copy
        const copyName = name.trim() ? t('editor.conflictNotice.copyName', { name: name.trim().slice(0, NAME_MAX - 10) }) : created.name.slice(0, NAME_MAX);
        try {
          ({ version } = await putDesign(copy.id, { scene, baseVersion: version, name: copyName }));
          copy = { id: copy.id, name: copyName };
        } catch (error) {
          if (repair(error)) continue;
          throw error;
        }
        while (mounted.current && store().designId === id && (store().dragging || unfinishedWork())) {
          // Begun after the copy was asked for: it holds the copy until it is confirmed or cancelled, and says so.
          if (unfinishedWork() && !current.current?.error) patch({ error: t('editor.conflictNotice.unfinished') });
          await pause(100);
        }
        // Edited while it was being saved: that goes onto the copy as well, before the editor leaves this design.
        if (store().designId === id && (store().scene !== scene || store().name !== name)) continue;
        break;
      }
      void qc.invalidateQueries({ queryKey: ['designs'] });
      void qc.invalidateQueries({ queryKey: ['rooms'] });
      qc.removeQueries({ queryKey: ['design', copy.id] }); // read afresh by the page that opens it
      if (store().designId === id && store().pendingPlacements.length > 0) writePendingEntries(copy.id, store().pendingPlacements);
      showToast(t('editor.conflictNotice.copied', { name: copy.name }), TOAST_MS);
      if (store().designId === id) useEditorStore.setState({ dirty: false, lastChangeAt: null });
      if (mounted.current && latest.current.routeId.current === id) void navigate(`/editor/${copy.id}`, { replace: true });
    } catch (error) {
      const left = copy && (await deleteDesign(copy.id).then(() => null, () => copy));
      const quota = isApiError(error) && error.code === 'QUOTA_EXCEEDED';
      patch({
        busy: null,
        copyRefused: quota,
        error: [
          quota ? t('editor.conflictNotice.copyRefused') : t('editor.conflictNotice.copyFailed', { reason: refusal(error) }),
          left && t('editor.conflictNotice.copyLeft', { name: left.name }),
          !copy && asked && !answered(error) && t('editor.conflictNotice.copyMaybe'),
        ].filter(Boolean).join(' '),
      });
    }
  };

  const openOther = async () => {
    const { designId: id, roomId } = store();
    if (refused() || !id || !roomId) return;
    patch({ busy: 'open', error: null, replacing: null });
    try {
      await reload(id, roomId, true);
    } catch (error) {
      patch({ busy: null, error: refusal(error) });
    }
  };

  /** Reads the version that would be lost, so that the question names it and the save replaces that one and no other. */
  const askReplace = async () => {
    const { designId: id, roomId } = store();
    if (!current.current?.copyRefused || refused() || !id || !roomId) return;
    patch({ busy: 'replace', error: null });
    try {
      const head = await fetchDesignHead(roomId, id);
      // An earlier replace whose answer was lost: the version there is this one.
      if (head && (await takeOwnSave(id, head.version))) return put(null);
      patch(head ? { busy: null, replacing: head } : { busy: null, error: t('apiErrors.NOT_FOUND') });
    } catch (error) {
      patch({ busy: null, error: refusal(error) });
    }
  };
  const replaceOther = async () => {
    const target = current.current?.replacing;
    const roomId = store().roomId;
    if (!target || refused() || !roomId || store().designId !== target.id) return;
    patch({ busy: 'replace', error: null });
    try {
      takeNewerRoom(roomId, await readRoom(roomId));
      const { message } = await latest.current.save.current({ overwrite: target.version, noNavigate: true });
      // A success closed the conflict; a third save meanwhile opened it anew (nothing chosen, not busy).
      if (current.current?.busy) patch({ busy: null, replacing: null, error: message ?? t('editor.switch.unsaved') });
    } catch (error) {
      patch({ busy: null, replacing: null, error: refusal(error) });
    }
  };
  const cancelReplace = () => patch({ replacing: null });

  return {
    conflict, isOpen, open, close, takeOwnSave,
    noteUnanswered,
    actions: { keepAsCopy, openOther, askReplace, replaceOther, cancelReplace },
  };
}
