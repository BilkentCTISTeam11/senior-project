import { createHash } from 'node:crypto';
import { getCurrentLegalDocument } from '@keyif/legal';
import en from '../i18n/locales/en.json';
import tr from '../i18n/locales/tr.json';
import { hasActiveDetectorConsent } from '../capture/detectorConsent';
import { objectPhotosGranted } from '../capture/surfaceLane';
import {
  consentCurrent, consentText, consentUpdateRequired, declineKey, DETECTOR_CONSENT_TYPES, detectorAccountFlagged, nextConsentCard,
  type ConsentMe, type DetectorConsentType,
} from '../capture/detectorConsent';
import { parseLegalMarkdown } from '../capture/LegalText';

const requirements = { CAPTURE: 2, DETECTOR: 1, OBJECT_PHOTOS: 1, OBJECT_PHOTOS_GEN: 1, TRAINING: 1 };
const row = (type: string, extra: Record<string, unknown> = {}) => ({ type, grantedAt: '2026-11-14T10:00:00Z', withdrawnAt: null, textVersion: 1, ...extra });
const me = (consents: ReturnType<typeof row>[], extra: Partial<ConsentMe> = {}): ConsentMe => ({
  features: ['ROOM_DETECTOR'], entitlements: { captureEnabled: true } as ConsentMe['entitlements'], consents, consentRequirements: requirements, ...extra,
});

describe('detector consent helpers (server semantics)', () => {
  it('needs the flag and the capture entitlement', () => {
    expect(detectorAccountFlagged(me([]))).toBe(true);
    expect(detectorAccountFlagged(me([], { features: [] }))).toBe(false);
    expect(detectorAccountFlagged(me([], { entitlements: { captureEnabled: false } as ConsentMe['entitlements'] }))).toBe(false);
    expect(detectorAccountFlagged(undefined)).toBe(false);
    expect(consentCurrent(me([row('DETECTOR')], { features: [] }), 'DETECTOR')).toBe(false);
  });
  it('counts only an active row at the required version or newer', () => {
    expect(consentCurrent(me([row('DETECTOR')]), 'DETECTOR')).toBe(true);
    expect(consentCurrent(me([row('DETECTOR', { textVersion: 3 })]), 'DETECTOR')).toBe(true); // >=, as on the server
    expect(consentCurrent(me([row('DETECTOR')], { consentRequirements: { ...requirements, DETECTOR: 2 } }), 'DETECTOR')).toBe(false);
    expect(consentCurrent(me([row('DETECTOR', { withdrawnAt: '2026-11-14T11:00:00Z' })]), 'DETECTOR')).toBe(false);
    expect(consentCurrent(me([row('DETECTOR', { textVersion: null })]), 'DETECTOR')).toBe(false); // no legacy "null = v2" here
    expect(consentCurrent(me([row('DETECTOR')], { consentRequirements: undefined }), 'DETECTOR')).toBe(false);
  });
  it('checks the whole chain: a stale GEN row under a withdrawn DETECTOR opens nothing', () => {
    const rows = [row('OBJECT_PHOTOS_GEN'), row('OBJECT_PHOTOS'), row('DETECTOR', { withdrawnAt: '2026-11-14T11:00:00Z' })];
    expect(consentCurrent(me(rows), 'OBJECT_PHOTOS_GEN')).toBe(false);
    expect(consentCurrent(me(rows), 'OBJECT_PHOTOS')).toBe(false);
    expect(consentCurrent(me([row('OBJECT_PHOTOS'), row('DETECTOR')]), 'OBJECT_PHOTOS')).toBe(true);
    expect(consentCurrent(me([row('OBJECT_PHOTOS_GEN'), row('DETECTOR')]), 'OBJECT_PHOTOS_GEN')).toBe(false); // OBJECT_PHOTOS missing
  });
  it('objectPhotosGranted is the same decision', () => {
    expect(objectPhotosGranted(me([row('DETECTOR'), row('OBJECT_PHOTOS')]) as never)).toBe(true);
    expect(objectPhotosGranted(me([row('OBJECT_PHOTOS')]) as never)).toBe(false);
  });
  it('shows one card at a time, in order, and never for an unflagged account', () => {
    expect(nextConsentCard(me([]), {}, 'u')).toBe('DETECTOR');
    expect(nextConsentCard(me([row('DETECTOR')]), {}, 'u')).toBe('OBJECT_PHOTOS');
    expect(nextConsentCard(me([row('DETECTOR'), row('OBJECT_PHOTOS')]), {}, 'u')).toBe('OBJECT_PHOTOS_GEN');
    expect(nextConsentCard(me([row('DETECTOR'), row('OBJECT_PHOTOS'), row('OBJECT_PHOTOS_GEN')]), {}, 'u')).toBeNull();
    expect(nextConsentCard(me([], { features: [] }), {}, 'u')).toBeNull();
    expect(nextConsentCard(undefined, {}, 'u')).toBeNull();
  });
  it('a declined card stays closed and does not advance to the next one', () => {
    const version = consentText('DETECTOR')!.version;
    expect(nextConsentCard(me([]), { [declineKey('u', 'DETECTOR', version)]: true }, 'u')).toBeNull();
    expect(nextConsentCard(me([]), { [declineKey('other', 'DETECTOR', version)]: true }, 'u')).toBe('DETECTOR');
  });
  it('asks for an app update when the server needs a newer text than the package ships', () => {
    expect(consentUpdateRequired(me([]), 'DETECTOR')).toBe(false);
    expect(consentUpdateRequired(me([], { consentRequirements: { ...requirements, DETECTOR: 2 } }), 'DETECTOR')).toBe(true);
  });
});

describe('legal texts from @keyif/legal', () => {
  it.each(DETECTOR_CONSENT_TYPES)('%s: the hash sent equals the sha256 of the Markdown shown', (type: DetectorConsentType) => {
    const text = consentText(type)!;
    expect(text.sha256).toBe(createHash('sha256').update(text.markdown, 'utf8').digest('hex'));
    expect(text.sha256).toBe(getCurrentLegalDocument(type, 'tr')!.sha256);
    expect(text.version).toBeGreaterThanOrEqual(1);
    expect(text.markdown.startsWith('# ')).toBe(true);
  });
  it('renders headings, bullets, levels and bold, and the filled 30-day period (no placeholder)', () => {
    const blocks = parseLegalMarkdown(consentText('OBJECT_PHOTOS')!.markdown);
    expect(blocks[0]).toMatchObject({ kind: 'heading', level: 0 });
    expect(blocks.some((b) => b.kind === 'bullet' && b.level === 1)).toBe(true);
    expect(blocks.some((b) => b.text.includes('30 gün'))).toBe(true);
    expect(blocks.some((b) => b.text.includes('[30]'))).toBe(false);
    expect(blocks.some((b) => b.text.includes('**'))).toBe(true); // bold markers are parsed at render time
  });
});

it('keeps the lawyer-draft legal strings identical in both locales (English renderings need the lawyer)', () => {
  expect(en.consent.legal).toEqual(tr.consent.legal);
  expect(tr.consent.legal.draft).toBe('TASLAK — avukat onayı gerekir.');
  expect(tr.consent.legal.withdraw.DETECTOR.items).toContain('Odalarına daha önce eklenen eşya kutuları kalır; istersen odadan silebilirsin.');
});

// Literals copied from docs/tasks/mobile/M9-3-consent-texts-tr.md (T4, T5): a silent edit of a lawyer draft fails here.
it('pins the T4 and T5 drafts verbatim', () => {
  expect(tr.consent.legal.notice).toEqual({
    title: 'Taramadan önce',
    items: ['Odada kimse olmasın.', 'Ekranları kapat, belgeleri ve fotoğrafları kaldır.'],
    detectorOn: 'Eşya tanıma açık.',
    photos: 'Eşyaların küçük fotoğrafları çekilecek.',
  });
  expect(tr.consent.legal.withdraw).toEqual({
    DETECTOR: { title: 'Nesne tanıma iznini geri çek?', items: [
      'Bundan sonraki taramalarda eşyalar otomatik tanınmaz.',
      'Nesne fotoğrafı ve 3B model izinlerin de geri çekilir.',
      "Renoda'daki fotoğrafların ve 3B modellerin silinir.",
      "fal.ai'ye daha önce gönderilmiş fotoğraflar orada en fazla 7 gün içinde silinir; bunu öne çekemiyoruz.",
      'Telefonundaki tanıma modeli ve tarama dosyalarındaki tanıma bilgileri (kamera konumları dahil), uygulamayı bu telefonda bir dahaki açışında silinir.',
      'Odalarına daha önce eklenen eşya kutuları kalır; istersen odadan silebilirsin.',
    ] },
    OBJECT_PHOTOS: { title: 'Nesne fotoğrafı iznini geri çek?', items: [
      'Bundan sonra fotoğraf çekilmez ve 3B model üretilmez.',
      'Nesne tanıma da çalışmaz: nesne fotoğrafı izni olmadan eşyalar otomatik tanınmaz.',
      "Renoda'daki nesne fotoğrafların, ekip kopyaları ve 3B modellerin silinir.",
      "fal.ai'ye gönderilmiş fotoğraflar orada en fazla 7 gün içinde silinir.",
      'Telefonundaki fotoğraflar, uygulamayı bu telefonda bir dahaki açışında silinir.',
    ] },
    OBJECT_PHOTOS_GEN: { title: '3B model iznini geri çek?', items: [
      'Bundan sonra fotoğrafların yurt dışına gönderilmez.',
      'Üretilmiş 3B modellerin silinir.',
      "fal.ai'deki fotoğraflar orada en fazla 7 gün içinde silinir.",
    ] },
  });
  expect(tr.consent.legal.after).toEqual({
    done: "İznin geri çekildi. Silme işlemi başlatıldı; Renoda'daki dosyaların silindi.",
    pending: 'İznin geri çekildi. Bazı dosyalar şu an silinemedi; kısa süre içinde yeniden denenecek.',
  });
});

/** Every string the person can see, flattened (arrays and nested objects included). */
const strings = (value: unknown): string[] => (typeof value === 'string' ? [value] : value && typeof value === 'object' ? Object.values(value).flatMap(strings) : []);
it('shows no internal tag (Q4, L7, ...) in any consent string, in either language', () => {
  for (const text of [...strings(tr.consent), ...strings(en.consent)]) expect(text).not.toMatch(/\[[^\]]*\]/);
});

it('the OBJECT_PHOTOS text says that declining switches object recognition off (the detector needs both consents)', () => {
  const doc = getCurrentLegalDocument('OBJECT_PHOTOS', 'tr');
  expect(doc?.markdown).toContain('**İzin vermezsen:** tarama yine çalışır; nesne tanıma çalışmaz.');
  expect(doc?.markdown).not.toContain('nesne tanıma yine çalışır');
  expect(tr.consent.legal.withdraw.OBJECT_PHOTOS.items.join(' ')).toContain('Nesne tanıma da çalışmaz');
  expect(tr.consent.status.needsPhotos).toContain('nesne tanıma çalışmaz');
});

it('hasActiveDetectorConsent: an active row of the three types, whatever the flag or plan; withdrawn rows and other types do not count', () => {
  const row = (type: string, withdrawnAt: string | null = null) => ({ type, grantedAt: '2026-11-10T10:00:00Z', withdrawnAt, textVersion: 1 });
  expect(hasActiveDetectorConsent({ consents: [row('OBJECT_PHOTOS')], features: [] } as never)).toBe(true);
  expect(hasActiveDetectorConsent({ consents: [row('DETECTOR', '2026-11-11T10:00:00Z'), row('CAPTURE'), row('TRAINING')] } as never)).toBe(false);
  expect(hasActiveDetectorConsent(undefined)).toBe(false);
});
