import type { AssessmentLimit, AssessmentReason, DesignAssessment, DesignMeasurement } from './assessment';

type Language = 'en' | 'tr';
type Localized = Readonly<Record<Language, string>>;
const labels: Record<DesignMeasurement['type'], Localized> = {
  viewAngle: { en: 'Viewing angle', tr: 'İzleme açısı' },
  viewDistance: { en: 'Seat-front to focal-front distance', tr: 'Oturma yerinin önünden odak biriminin önüne mesafe' },
  sightLineBlockers: { en: 'Sight line obstructed', tr: 'Görüş hattı kapalı' },
  facesAwayDeg: { en: 'Smallest angle toward a seating target', tr: 'Oturma grubunun odak noktalarına en küçük açı' },
  coffeeEdgeGap: { en: 'Seat-to-table edge gap', tr: 'Oturma yeriyle sehpanın kenarları arasındaki boşluk' },
  coffeeAlong: { en: 'Coffee table position along the seating axis', tr: 'Sehpanın oturma ekseni üzerindeki konumu' },
  coffeeLateral: { en: 'Coffee table offset from the seating axis', tr: 'Sehpanın oturma ekseninden sapması' },
  chairFacingDeg: { en: 'Chair-facing angle', tr: 'Sandalyenin yön açısı' },
  chairEdgeGap: { en: 'Chair front offset from the table edge', tr: 'Sandalye önünün masa kenarına göre konumu' },
  chairOverlap: { en: 'Chair tuck condition', tr: 'Sandalyenin masa altındaki konumu' },
  chairPullout: { en: 'Chair pull-out clearance', tr: 'Sandalyeyi geri çekme boşluğu' },
  groupSeparation: { en: 'Minimum gap between groups', tr: 'Gruplar arasındaki en dar geçiş' },
  supportState: { en: 'Unsupported placement', tr: 'Desteksiz yerleşim' },
  bedSideOpen: { en: 'Accessible bed sides', tr: 'Yatağın erişilebilir yanları' },
  bedNightstandGap: { en: 'Bedside gap measurement', tr: 'Yatak yanı boşluk ölçümü' },
  seatsPerSide: { en: 'Seat distribution excess', tr: 'Oturma dağılımındaki fazlalık' },
  storageFrontClear: { en: 'Clear space in front of storage', tr: 'Depolama biriminin önündeki boşluk' },
  edgeGap: { en: 'Footprint gap', tr: 'Taban izleri arasındaki mesafe' },
  unsafeIssueCount: { en: 'Observed geometry issues', tr: 'Belirlenen geometri sorunlarının sayısı' },
  openingIssueCount: { en: 'Observed opening access issues', tr: 'Belirlenen açıklık erişimi sorunlarının sayısı' },
};

const reasons: Record<AssessmentReason, Localized> = {
  no_binding: { en: 'No matching relationship is available.', tr: 'Bu kurala uyan bir ilişki bulunamadı.' },
  role_unresolved: { en: 'A furniture assignment needed for the rule is unresolved.', tr: 'Kural için gereken mobilya ilişkisi belirlenemedi.' },
  condition_not_met: { en: 'The rule does not apply to this arrangement.', tr: 'Bu kural mevcut düzen için geçerli değil.' },
  generation_only: { en: 'This relationship supplies placement context.', tr: 'Bu ilişki yerleşim için bağlam sağlıyor.' },
  subject_unavailable: { en: 'Furniture needed for this measurement is unavailable.', tr: 'Bu ölçüm için gereken mobilya mevcut değil.' },
  dimensions_missing: { en: 'Furniture dimensions needed for assessment are unavailable.', tr: 'Değerlendirme için gereken mobilya ölçüleri mevcut değil.' },
  screen_width_unavailable: { en: 'Measured screen width is unavailable, so the viewing range is undetermined.', tr: 'Ekran genişliği ölçüsü bulunmadığı için izleme aralığı belirlenemiyor.' },
  nonfinite_measurement: { en: 'The geometry did not produce a usable measurement.', tr: 'Geometri kullanılabilir bir ölçüm vermedi.' },
  no_opening_path: { en: 'There are no openings to check.', tr: 'Kontrol edilecek bir kapı veya pencere yok.' },
};
const number = {
  en: new Intl.NumberFormat('en', { maximumSignificantDigits: 6, useGrouping: false }),
  tr: new Intl.NumberFormat('tr', { maximumSignificantDigits: 6, useGrouping: false }),
};

function quantity(n: number, unit: DesignMeasurement['unit'], language: Language): string {
  return number[language].format(n) + (unit === 'deg' ? '°' : unit === 'm' ? ' m' : '');
}

function describeLimit(limit: AssessmentLimit, language: Language): string {
  const value = (n: number) => quantity(n, limit.unit, language);
  const min = limit.min;
  const max = limit.max;
  if (min !== undefined && max !== undefined) {
    return limit.exclusive ? `> ${value(min)}, < ${value(max)}` : `${value(min)}–${value(max)}`;
  }
  return min !== undefined ? `≥ ${value(min)}` : max !== undefined ? `≤ ${value(max)}` : '';
}

export function describeAssessment(row: Omit<DesignAssessment, 'explanation'>): Localized {
  const describe = (language: Language): string => {
    const parts: string[] = [];
    if (row.measurement) {
      const { type, value, unit } = row.measurement;
      const label = labels[type][language];
      const measurement = quantity(value, unit, language);
      parts.push(language === 'en' ? `${label} is ${measurement}.` : `${label} ${measurement}.`);
      const primary = row.appliedLimit ?? row.limits[0];
      if (primary) {
        const band = describeLimit(primary, language);
        if (band) parts.push(language === 'en' ? `The applicable limit is ${band}.` : `Uygulanan sınır ${band}.`);
      }
    }
    if (row.reason) parts.push(reasons[row.reason][language]);
    if (row.binding?.uncertain && row.measurement) {
      parts.push(language === 'en' ? 'Furniture assignment is uncertain.' : 'Mobilyaların bu ilişkiye atanması kesin değil.');
    }
    return parts.join(' ');
  };
  return { en: describe('en'), tr: describe('tr') };
}
