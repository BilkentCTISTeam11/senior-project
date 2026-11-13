import { useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { nestedPairs } from '@keyif/scene-engine';
import { Alert } from '../components/ui/Alert';
import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import type { HomeDetail } from './homes.api';
import { useDeleteRoom } from './rooms.api';

const key = (homeId: string) => `homes.overlapDismissed.${homeId}`;
const pairKey = (p: { aId: string; bId: string }) => `${p.aId}|${p.bId}`;

/** The pair keys dismissed on this device for this home; an unreadable or missing store is "none". */
export function readDismissed(homeId: string): Set<string> {
  try {
    const raw = window.localStorage.getItem(key(homeId));
    const list: unknown = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : []);
  } catch {
    return new Set();
  }
}

function writeDismissed(homeId: string, keys: Set<string>) {
  try {
    window.localStorage.setItem(key(homeId), JSON.stringify([...keys]));
  } catch {
    /* storage unavailable: the dismissal lasts until the page is left */
  }
}

/** P3-6n: rooms scanned inside each other (the same place twice). One row per nested pair not dismissed. */
export function OverlapCard({ home }: { home: HomeDetail }) {
  const [dismissed, setDismissed] = useState(() => readDismissed(home.id));
  const pairs = useMemo(() => nestedPairs(home), [home]);
  const open = pairs.filter((p) => !dismissed.has(pairKey(p)));
  if (open.length === 0) return null;
  const dismiss = (k: string) => {
    const next = new Set(dismissed).add(k);
    setDismissed(next);
    writeDismissed(home.id, next);
  };
  return <OverlapRows home={home} open={open} onDismiss={dismiss} />;
}

// The rows hold the delete mutation, so a home without nested rooms never touches the rooms API.
function OverlapRows({ home, open, onDismiss }: { home: HomeDetail; open: { aId: string; bId: string; share: number }[]; onDismiss: (key: string) => void }) {
  const { t } = useTranslation();
  const deleteRoom = useDeleteRoom();
  const [choosing, setChoosing] = useState<string | null>(null);
  const [error, setError] = useState(false);
  const nameOf = useCallback((id: string) => {
    const s = home.spaces.find((x) => x.id === id);
    return s ? s.room.name.trim() || (s.roomType ? t(`roomType.${s.roomType}`) : t(`homes.kind.${s.kind}`)) : '';
  }, [home, t]);
  const remove = async (spaceId: string) => {
    const space = home.spaces.find((s) => s.id === spaceId);
    if (!space) return;
    setError(false);
    try {
      await deleteRoom.mutateAsync(space.room.id);
      setChoosing(null);
    } catch {
      setError(true);
    }
  };

  return (
    <Card data-testid="home-overlap-card" className="space-y-3 p-3">
      {open.map((p) => {
        const k = pairKey(p);
        return (
          <div key={k} data-testid="home-overlap-row" className="space-y-2">
            <p className="text-sm font-medium">{t('homes.overlap.pair', { a: nameOf(p.aId), b: nameOf(p.bId), share: Math.round(p.share * 100) })}</p>
            <p className="text-xs text-ink-500">{t('homes.overlap.hint')}</p>
            {choosing === k ? (
              <div className="flex flex-wrap items-center gap-2" role="group" aria-label={t('homes.overlap.which')}>
                <span className="text-xs text-ink-700">{t('homes.overlap.which')}</span>
                {[p.aId, p.bId].map((id) => (
                  <Button key={id} size="sm" variant="danger" disabled={deleteRoom.isPending} onClick={() => void remove(id)}>{t('homes.overlap.deleteNamed', { name: nameOf(id) })}</Button>
                ))}
                <Button size="sm" variant="secondary" onClick={() => setChoosing(null)}>{t('common.cancel')}</Button>
              </div>
            ) : (
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="secondary" onClick={() => { setError(false); setChoosing(k); }}>{t('homes.overlap.deleteOne')}</Button>
                <Button size="sm" variant="ghost" onClick={() => { setChoosing(null); onDismiss(k); }}>{t('homes.overlap.keep')}</Button>
              </div>
            )}
          </div>
        );
      })}
      {error && <Alert tone="danger">{t('common.error')}</Alert>}
    </Card>
  );
}
