import { describe, expect, it } from 'vitest';
import en from '../i18n/locales/en.json';
import tr from '../i18n/locales/tr.json';
import { formatDateTime } from './format';

describe('formatDateTime', () => {
  const iso = '2026-12-01T00:00:00.000Z';
  it('gives the day with its time, in the admin\'s language (Turkish when none is given)', () => {
    const local = new Date(iso);
    const hhmm = `${String(local.getHours()).padStart(2, '0')}:${String(local.getMinutes()).padStart(2, '0')}`;
    expect(formatDateTime(iso)).toContain(hhmm);
    expect(formatDateTime(iso)).toMatch(/2026/);
    expect(formatDateTime(iso, 'tr')).toBe(formatDateTime(iso));
    expect(formatDateTime(iso, 'en')).toContain(hhmm);
    expect(formatDateTime(iso, 'en')).toBe(local.toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }));
    expect(formatDateTime(iso, 'en-US')).toBe(formatDateTime(iso, 'en'));
    expect(formatDateTime(iso, 'en')).not.toBe(formatDateTime(iso, 'tr'));
  });
  it('a missing or unreadable date is a dash, never "Invalid Date"', () => {
    expect(formatDateTime(null)).toBe('—');
    expect(formatDateTime(undefined, 'en')).toBe('—');
    expect(formatDateTime('')).toBe('—');
    for (const junk of ['not a date', '2026-13-45T99:00:00Z', 'x']) {
      expect(formatDateTime(junk), junk).toBe('—');
      expect(formatDateTime(junk, 'en'), junk).toBe('—');
    }
  });
});

/** OC-09 A2 writes the audit action `evidence.view`; the audit log page reads its label as `evidence_view`. */
describe('admin.audit.actions.evidence_view', () => {
  it('has a label in both languages', () => {
    expect((tr as unknown as { admin: { audit: { actions: Record<string, string> } } }).admin.audit.actions.evidence_view).toBe('Çekim fotoğrafları görüntülendi');
    expect((en as unknown as { admin: { audit: { actions: Record<string, string> } } }).admin.audit.actions.evidence_view).toBe('Shoot photos viewed');
  });
});
