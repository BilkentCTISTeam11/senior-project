import { effectiveAnchor } from '@keyif/scene-schema';
import { captureCheckText } from '../rooms/captureCheckText';
import i18n from '../i18n';
import { checks, check, document } from '../test-utils/roomCheckFixtures';

const sentences = {
  en: [
    'The ceiling is 2.20 m high. Is that right?',
    'The corner between the 4.10 m and 3.20 m walls is 84°. Is that right?',
    'A door on the 3.20 m wall is 52 cm wide. Is that right?',
    'A window on the 4.10 m wall has a sill 180 cm above the floor.',
    'A window on the 4.10 m wall reaches 2.80 m, above the 2.70 m ceiling. Is that right?',
    'An interior wall is 5 cm thick. Is that right?',
    'Lamp #1 may be outside the room. Its bottom and top are at 0.10–3.00 m; the local floor and ceiling are at 0.20–2.70 m. Is that right?',
    'Lamp #1 crosses a wall by more than 5 cm. Is that right?',
    'Lamp #1 is 60 cm from the 2.70 m ceiling. Is its type right?',
    'Sconce #2 is centred 100 cm from the wall. Is its type right?',
    'Lamp #1 is 60 cm from the ceiling.',
  ],
  tr: [
    'Tavan yüksekliği 2,20 m. Doğru mu?',
    '4,10 m ve 3,20 m duvarlar arasındaki köşe 84°. Doğru mu?',
    '3,20 m duvardaki bir kapı 52 cm genişliğinde. Doğru mu?',
    '4,10 m duvardaki bir pencere için denizlik zeminden 180 cm yüksekte.',
    '4,10 m duvardaki bir pencere 2,80 m yüksekliğe ulaşıyor; tavan 2,70 m. Doğru mu?',
    'Bir iç duvar 5 cm kalınlığında. Doğru mu?',
    'Lamba #1 odanın dışında olabilir. Alt ve üst yüksekliği 0,10–3,00 m; o noktadaki zemin ve tavan 0,20–2,70 m. Doğru mu?',
    'Lamba #1 duvarı 5 cm’den fazla aşıyor. Doğru mu?',
    'Lamba #1, 2,70 m yükseklikteki tavandan 60 cm uzakta. Türü doğru mu?',
    'Aplik #2 merkezinin duvara uzaklığı 100 cm. Türü doğru mu?',
    'Lamba #1 tavandan 60 cm uzakta.',
  ],
};

test.each(['en', 'tr'] as const)('every check code has a measured, localized sentence (%s)', async (locale) => {
  await i18n.changeLanguage(locale);
  const names = locale === 'en' ? ['Lamp', 'Sconce'] : ['Lamba', 'Aplik'];
  checks.forEach((item, index) => expect(captureCheckText(item, document, i18n.t, locale, names)).toBe(sentences[locale][index]));
  expect(captureCheckText(check('FUTURE_CODE'), document, i18n.t, locale)).toBe(locale === 'en'
    ? 'Part of this scan needs a check. Does it look right?' : 'Taramanın bir bölümünü kontrol etmen gerekiyor. Doğru görünüyor mu?');
});

test('object anchor variants follow the effective anchor and names match category + list index', () => {
  expect(effectiveAnchor(document.capturedObjects[0]!)).toBe('CEILING');
  expect(effectiveAnchor(document.capturedObjects[1]!)).toBe('WALL');
  expect(captureCheckText(checks[8]!, document, i18n.getFixedT('en'), 'en')).toMatch(/Chandelier #1.*60 cm/);
  expect(captureCheckText(checks[9]!, document, i18n.getFixedT('en'), 'en')).toMatch(/Wall sconce #2.*100 cm/);
});


test.each(['en', 'tr'] as const)('anchor wording follows type plus effective anchor and the measured wallGap (%s)', async (locale) => {
  await i18n.changeLanguage(locale);
  const wall = checks[9]!;
  const ceiling = checks[8]!;
  const withAnchors = { ...document, capturedObjects: document.capturedObjects.map((object) => ({ ...object, anchor: 'FLOOR' as const })) };
  expect(captureCheckText(wall, withAnchors, i18n.t, locale)).toMatch(locale === 'en' ? /centred 100 cm from the wall/ : /duvara uzaklığı 100 cm/);
  expect(captureCheckText(ceiling, withAnchors, i18n.t, locale)).toMatch(locale === 'en' ? /60 cm from the 2.70 m ceiling/ : /2,70 m yükseklikteki tavandan 60 cm/);
  const both = { ...document, capturedObjects: document.capturedObjects.map((object) => ({ ...object, anchor: 'CEILING' as const })) };
  const sentence = captureCheckText(wall, both, i18n.t, locale);
  expect(sentence).toContain('100 cm');
  expect(sentence).toContain('60 cm');
  expect(sentence).toContain(locale === 'en' ? '2.70 m ceiling' : '2,70 m');
});
