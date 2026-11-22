/** CV3-09 §7.4 — one polite live region for "Kapaklar açıldı" / "Çekmece açıldı"; the same text twice in a row is spoken twice. */
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useStorageView } from './storageView.store';

export function StorageAnnouncer() {
  const { t } = useTranslation();
  const announcement = useStorageView((s) => s.announcement);
  const [spoken, setSpoken] = useState('');
  useEffect(() => {
    const empty = window.setTimeout(() => setSpoken(''), 0);
    if (!announcement) return () => window.clearTimeout(empty);
    const speak = window.setTimeout(() => setSpoken(t(`editor.storage.announce.${announcement.key}`)), 60);
    return () => {
      window.clearTimeout(empty);
      window.clearTimeout(speak);
    };
  }, [announcement, t]);
  return (
    <p role="status" aria-live="polite" data-testid="storage-notice" className="sr-only">
      {spoken}
    </p>
  );
}
