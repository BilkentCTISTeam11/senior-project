import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { isApiError } from '../../api/client';
import { toErrorText } from '../../lib/errorText';
import { photoOk } from '../useProductPhotos';
import { answerLost, brokenOff, MAX_PHOTOS, MAX_TILES, type Tile, useBoardNow, useUploadPhoto } from './moodboard.api';

const SCOPE = 'projects.moodboard';
/** So long after a stop the board is read once more: a server that had the file already needs a moment to add it. */
const SECOND_LOOK_MS = 5000;

/** One chosen file (docs/tasks/pro/PRO-V1-24-moodboard.md 10.3, "The list of files"). */
export interface Picture {
  id: number;
  file: File;
  state: 'waiting' | 'sending' | 'added' | 'refused' | 'lost';
  /** Why it was refused, or why it was not sent. */
  reason?: string;
  /** The tile that an answer named. */
  tileId?: string;
  /** Once an answer was lost: the pictures that were on the board before the file was sent for the first time. */
  before?: ReadonlySet<string>;
  /** The number of the last lost answer, and how many this file has. */
  lostAt?: number;
  losses: number;
  /** What the board said after a lost answer; 'soon': the file was stopped, and a second look follows. */
  look?: 'pending' | 'soon' | 'done' | 'failed';
}
export type Remark = 'justAdded' | 'twice';

const photosOf = (tiles: readonly Tile[]) => tiles.filter((i) => i.kind === 'PHOTO').map((i) => i.id);

/**
 * The pictures that no answer accounts for, by the file whose answer was lost: those that came after the file was sent, each for one file only, the last
 * one that was lost first. Worked out from the board as it is, because a slow server can add a picture after the first look.
 */
export function unexplained(pictures: readonly Picture[], answered: ReadonlySet<string>, tiles: readonly Tile[]): Map<number, string[]> {
  const free = new Set(photosOf(tiles).filter((id) => !answered.has(id)));
  const claims = new Map<number, string[]>();
  for (const p of pictures.filter((i) => i.before).sort((a, b) => b.lostAt! - a.lostAt!)) {
    const own = [...free].filter((id) => !p.before!.has(id));
    for (const id of own) free.delete(id);
    claims.set(p.id, own);
  }
  return claims;
}

/** What the tiles of lost answers say, and which files may be on the board twice. */
export function remarksOf(pictures: readonly Picture[], claims: ReadonlyMap<number, string[]>, tiles: readonly Tile[]) {
  const remarks = new Map<string, Remark>();
  const twice = new Set<number>();
  for (const p of pictures) {
    const own = [...(claims.get(p.id) ?? [])];
    const found = own.length > 0;
    if (p.tileId && tiles.some((i) => i.id === p.tileId)) own.push(p.tileId);
    const double = found && own.length > 1 && (p.state === 'added' || p.losses > 1);
    if (double) twice.add(p.id);
    if (double || (found && p.state !== 'added')) for (const id of own) remarks.set(id, double ? 'twice' : 'justAdded');
  }
  return { remarks, twice };
}

/**
 * The chosen files, sent one after the other. A file that cannot be used does not stop the others; a full board, too many requests or a lost answer
 * does. `onEnd` is told when the sending has ended and whether every file of that run was added; not after the page was left.
 */
export function usePictures(projectId: string, tiles: readonly Tile[], beforeWrite: () => void, onEnd: (allAdded: boolean) => void) {
  const { t } = useTranslation();
  const upload = useUploadPhoto(projectId);
  const { now, read } = useBoardNow(projectId);
  const [list, setList] = useState<{ pictures: readonly Picture[]; answered: ReadonlySet<string>; sending: boolean }>({ pictures: [], answered: new Set(), sending: false });
  /** What the sending goes by: it runs on over many renders. */
  const latest = useRef(list);
  const change = (next: Partial<typeof list>) => {
    latest.current = { ...latest.current, ...next };
    setList(latest.current);
  };
  const put = (id: number, next: Partial<Picture>) => change({ pictures: latest.current.pictures.map((p) => (p.id === id ? { ...p, ...next } : p)) });
  const queue = useRef<number[]>([]);
  /** The files of this run: those that are sent, and those that were refused when they were chosen for it. */
  const run = useRef(new Set<number>());
  /** Stops the file that is being sent. */
  const halt = useRef<AbortController | null>(null);
  const count = useRef(0);
  const left = useRef(false);
  const later = useRef(new Set<ReturnType<typeof setTimeout>>());
  // Left with the page: nobody could stop the upload any more, and after coming back the other writes would wait for it.
  useEffect(() => {
    const looks = later.current;
    left.current = false;
    return () => {
      left.current = true;
      halt.current?.abort();
      for (const timer of looks) clearTimeout(timer);
      looks.clear();
    };
  }, []);
  const ends = useRef(onEnd);
  useEffect(() => {
    ends.current = onEnd;
  });

  /** The second look after a stop, unless the file was sent again or taken out meanwhile. */
  const lookLater = (id: number, lostAt: number) => {
    const same = () => latest.current.pictures.some((p) => p.id === id && p.state === 'lost' && p.lostAt === lostAt);
    const timer = setTimeout(() => {
      later.current.delete(timer);
      if (!same()) return;
      void read().then((ok) => {
        if (!left.current && same()) put(id, { look: ok ? 'done' : 'failed' });
      });
    }, SECOND_LOOK_MS);
    later.current.add(timer);
  };

  /** One file. 'stop': the others wait; 'over': the person is gone. */
  const sendOne = async (p: Picture): Promise<'next' | 'stop' | 'over'> => {
    const here = now();
    const full = here.length >= MAX_TILES ? 'MOODBOARD_LIMIT' : photosOf(here).length >= MAX_PHOTOS ? 'MOODBOARD_PHOTO_LIMIT' : null;
    if (full) {
      put(p.id, { reason: t(`${SCOPE}.errors.${full}`) });
      return 'stop';
    }
    const before = new Set(photosOf(here));
    put(p.id, { state: 'sending', reason: undefined });
    beforeWrite();
    const { signal } = (halt.current = new AbortController());
    // Not left to the request alone: it may still wait for another write.
    const stopped = new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason as Error)));
    try {
      const { id: tileId } = await Promise.race([upload.mutateAsync({ file: p.file, signal }), stopped]);
      put(p.id, { state: 'added', tileId });
      change({ answered: new Set([...latest.current.answered, tileId]) });
      return 'next';
    } catch (error) {
      // Broken off with the session: the board is not this person's to read any more.
      if (left.current || (brokenOff(error) && !signal.aborted)) {
        put(p.id, { state: p.state });
        return 'over';
      }
      if (answerLost(error)) {
        const lostAt = ++count.current;
        put(p.id, { state: 'lost', before: p.before ?? before, lostAt, losses: p.losses + 1, look: 'pending' });
        const ok = await read();
        put(p.id, { look: !ok ? 'failed' : signal.aborted ? 'soon' : 'done' });
        if (signal.aborted && !left.current) lookLater(p.id, lostAt);
        return 'stop';
      }
      const reason = toErrorText(t, error, SCOPE);
      if (isApiError(error) && (error.statusCode === 400 || error.statusCode === 413)) {
        put(p.id, { state: 'refused', reason });
        return 'next';
      }
      put(p.id, { state: p.state, reason });
      return 'stop';
    }
  };
  const send = async (ids: readonly number[]) => {
    for (const id of ids) run.current.add(id);
    queue.current.push(...ids.filter((id) => !queue.current.includes(id)));
    if (latest.current.sending) return;
    change({ sending: true });
    let over = false;
    for (let id = queue.current.shift(); id !== undefined; id = queue.current.shift()) {
      const p = latest.current.pictures.find((i) => i.id === id);
      if (!p || (p.state !== 'waiting' && p.state !== 'lost')) continue; // taken out of the list
      const then = await sendOne(p);
      over = then === 'over' || left.current;
      if (then === 'stop' || over) queue.current = [];
    }
    change({ sending: false });
    const allAdded = latest.current.pictures.every((p) => p.state === 'added' || !run.current.has(p.id));
    run.current.clear();
    if (!over) ends.current(allAdded);
  };
  const waiting = () => latest.current.pictures.filter((p) => p.state === 'waiting').map((p) => p.id);

  const claims = unexplained(list.pictures, list.answered, tiles);
  return {
    ...list,
    claims,
    ...remarksOf(list.pictures, claims, tiles),
    choose: (files: readonly File[]) => {
      const added = files.map((file): Picture => {
        const ok = photoOk(file);
        return { id: ++count.current, file, losses: 0, state: ok ? 'waiting' : 'refused', reason: ok ? undefined : t(`${SCOPE}.pictures.limits`) };
      });
      change({ pictures: [...latest.current.pictures, ...added] });
      for (const p of added) run.current.add(p.id);
      void send(waiting());
    },
    /** The file that is being sent counts as one whose answer was lost, and the others wait. */
    stop: () => halt.current?.abort(),
    sendRest: () => void send(waiting()),
    sendAgain: (id: number) => void send([id]),
    /** What was found for the file stays found: it is not another file's picture. */
    takeOut: (id: number) =>
      change({ pictures: latest.current.pictures.filter((p) => p.id !== id), answered: new Set([...latest.current.answered, ...(claims.get(id) ?? [])]) }),
    clear: () => change({ pictures: [] }),
  };
}
export type Pictures = ReturnType<typeof usePictures>;
