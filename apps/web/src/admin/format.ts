/** Date and duration formatting shared by the admin screens (Turkish locale, like the rest of the console). */

export const formatDate = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleDateString('tr-TR', { day: '2-digit', month: 'short', year: 'numeric' }) : '—';

export const formatDayTime = (iso: string) =>
  new Date(iso).toLocaleString('tr-TR', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });

/**
 * "14 Kas 2026 09:30": a day with its time, where the year matters (a judgement, a pre-check), in the given language
 * (the admin's; Turkish when none is given, like the rest of the console).
 */
export const formatDateTime = (iso: string | null | undefined, lang = 'tr') => {
  const date = iso ? new Date(iso) : null;
  // A missing or unreadable date is a dash, never "Invalid Date".
  if (!date || Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString(lang.startsWith('en') ? 'en-GB' : 'tr-TR', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
};

const units: [Intl.RelativeTimeFormatUnit, number][] = [
  ['day', 86_400_000],
  ['hour', 3_600_000],
  ['minute', 60_000],
];

/** "2 saat önce", "18 dakika önce". */
export function timeAgo(iso: string, lang = 'tr'): string {
  const diff = new Date(iso).getTime() - Date.now();
  const rtf = new Intl.RelativeTimeFormat(lang, { numeric: 'auto' });
  for (const [unit, ms] of units) {
    if (Math.abs(diff) >= ms || unit === 'minute') return rtf.format(Math.round(diff / ms), unit);
  }
  return rtf.format(0, 'minute');
}

/** 134 → "2 sa 14 dk". */
export function formatMinutes(minutes: number, lang = 'tr'): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  const [hu, mu] = lang === 'tr' ? ['sa', 'dk'] : ['h', 'min'];
  return h > 0 ? `${h} ${hu} ${m} ${mu}` : `${m} ${mu}`;
}

export const initialsOf = (name: string): string => {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  return (parts[0]![0]! + (parts.length > 1 ? parts[parts.length - 1]![0]! : '')).toLocaleUpperCase('tr');
};
