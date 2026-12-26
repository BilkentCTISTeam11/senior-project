import { useEffect, useLayoutEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../../components/ui/Button';
import { cn } from '../../lib/cn';
import { PHOTO_TYPES } from '../useProductPhotos';
import type { Picture, Pictures } from './usePictures';

const SCOPE = 'projects.moodboard.pictures';

/** Chooses pictures and shows what became of each file. The sending goes on when the panel is closed. */
export function PicturePanel({ pictures, full }: { pictures: Pictures; /** No more pictures can be added. */ full: boolean }) {
  const { t } = useTranslation();
  const input = useRef<HTMLInputElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => (button.current?.disabled ? list.current : button.current)?.focus(), []);
  const { sending, pictures: files } = pictures;
  const waits = !sending && files.some((p) => p.state === 'waiting');
  const toList = () => list.current?.focus();
  // The last picture that fits turns the button off, and a disabled button loses the focus.
  useLayoutEffect(() => {
    if (full && document.activeElement === button.current) list.current?.focus();
  }, [full]);
  /** The pressed button goes with its row, and the last row with the list. */
  const without = (change: () => void, last: boolean) => {
    change();
    if (!button.current?.disabled) button.current?.focus();
    else if (last) button.current.closest('section')?.focus();
    else toList();
  };
  return (
    <>
      <p className="text-sm text-ink-700">{t(`${SCOPE}.rights`)}</p>
      <p className="text-sm text-ink-500">{t(`${SCOPE}.limits`)}</p>
      <input
        ref={input}
        type="file"
        multiple
        accept={PHOTO_TYPES.join(',')}
        className="hidden"
        aria-label={t(`${SCOPE}.choose`)}
        onChange={(e) => {
          const chosen = [...(e.target.files ?? [])];
          e.target.value = ''; // the same file can be chosen again
          if (chosen.length > 0) pictures.choose(chosen);
        }}
      />
      <Button ref={button} type="button" variant="secondary" disabled={full} onClick={() => input.current?.click()}>{t(`${SCOPE}.choose`)}</Button>
      {files.length > 0 && (
        <>
          <Progress pictures={pictures} />
          <ul ref={list} tabIndex={-1} aria-label={t(`${SCOPE}.list`)} className="max-h-72 divide-y divide-ink-200 overflow-y-auto rounded-xl border border-ink-200 outline-none">
            {files.map((p) => <Row key={p.id} picture={p} pictures={pictures} full={full} toList={toList} onTakeOut={() => without(() => pictures.takeOut(p.id), files.length === 1)} />)}
          </ul>
          <div className="flex flex-wrap gap-2">
            {waits && <Button type="button" disabled={full} onClick={() => { toList(); pictures.sendRest(); }}>{t(`${SCOPE}.sendRest`)}</Button>}
            {!sending && <Button type="button" variant="secondary" onClick={() => without(pictures.clear, true)}>{t(`${SCOPE}.clear`)}</Button>}
          </div>
        </>
      )}
    </>
  );
}

/** How far the sending is. It stands under the add row too while the panel is closed. */
export function Progress({ pictures: { pictures, sending } }: { pictures: Pictures }) {
  const { t } = useTranslation();
  return (
    <p role="status" className="text-sm font-medium">
      {t(`${SCOPE}.progress`, { count: pictures.length, done: pictures.filter((p) => p.state === 'added').length })}
      {sending && <span className="font-normal"> · {t(`${SCOPE}.stay`)}</span>}
    </p>
  );
}

/** Stops the file that is being sent. It goes when that is over, pressed or not. */
function Stop({ name, onStop }: { name: string; onStop: () => void }) {
  const { t } = useTranslation();
  const button = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const own = button.current;
    return () => {
      if (own && document.activeElement === own) own.closest('ul')?.focus();
    };
  }, []);
  return (
    <Button ref={button} type="button" size="sm" variant="secondary" className="h-11" aria-label={t(`${SCOPE}.stopNamed`, { name })} onClick={onStop}>
      {t(`${SCOPE}.stop`)}
    </Button>
  );
}

function Row({ picture: p, pictures, full, toList, onTakeOut }: { picture: Picture; pictures: Pictures; full: boolean; toList: () => void; onTakeOut: () => void }) {
  const { t } = useTranslation();
  const found = Boolean(pictures.claims.get(p.id)?.length);
  const text = () => {
    if (p.state === 'refused') return t(`${SCOPE}.refused`, { reason: p.reason });
    if (p.state === 'waiting' && p.reason) return t(`${SCOPE}.notSent`, { reason: p.reason });
    if (p.state !== 'lost') return t(`${SCOPE}.${p.state}`);
    if (found) return t(`${SCOPE}.maybe`);
    if (p.look === 'pending') return t(`${SCOPE}.checking`);
    if (p.look === 'soon') return t(`${SCOPE}.soon`);
    return t(p.look === 'failed' ? 'projects.moodboard.addLost' : `${SCOPE}.failed`);
  };
  const bad = p.state === 'refused' || p.state === 'lost' || Boolean(p.reason);
  return (
    <li data-file={p.file.name} className="space-y-1 p-3 text-sm">
      <p className="truncate font-semibold">{p.file.name}</p>
      <p className={cn(bad ? 'text-danger-600' : 'text-ink-500')}>
        {text()}
        {p.state === 'lost' && p.reason && ` ${t(`${SCOPE}.notSent`, { reason: p.reason })}`}
        {pictures.twice.has(p.id) && <span className="block text-warning-600">{t(`${SCOPE}.twice`)}</span>}
      </p>
      {p.state === 'sending' && <Stop name={p.file.name} onStop={pictures.stop} />}
      {p.state !== 'sending' && p.look !== 'pending' && (
        <div className="flex flex-wrap gap-2">
          {p.state === 'lost' && (
            <Button type="button" size="sm" variant="secondary" className="h-11" disabled={full} aria-label={t(`${SCOPE}.againNamed`, { name: p.file.name })} onClick={() => { toList(); pictures.sendAgain(p.id); }}>
              {t(`${SCOPE}.again`)}
            </Button>
          )}
          <Button type="button" size="sm" variant="ghost" className="h-11" aria-label={t(`${SCOPE}.takeOutNamed`, { name: p.file.name })} onClick={onTakeOut}>
            {t(`${SCOPE}.takeOut`)}
          </Button>
        </div>
      )}
    </li>
  );
}
