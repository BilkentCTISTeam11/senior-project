import type { MatchEntry } from './matchTypes';

/**
 * The words a person reads for a proposal entry's reason. The worker writes `reasonTr`, and runs stored earlier still carry its older, more technical
 * texts ("Kanıt yetersiz", "Otomatik: puan ..."); these codes are worded here, in the editor's own language files, whatever the run says. Every other code
 * keeps the worker's plain sentence.
 */
const WORDED = new Set(['R1', 'R2', 'R1_AC', 'R1_HOOD', 'AUTO', 'KITCHEN_RUN', 'AUTO_SIZE', 'LOW_QUALITY', 'CURTAIN_BEHIND']);

export function reasonText(t: (key: string, options?: Record<string, unknown>) => string, entry: Pick<MatchEntry, 'reasonCode' | 'reasonTr' | 'autoBasis' | 'autoAmbiguous' | 'autoLoose' | 'axisMask' | 'lowReason'> & { candidates?: ReadonlyArray<Pick<MatchEntry['candidates'][number], 'sizeDeltaCm'>> }): string {
  if (!WORDED.has(entry.reasonCode)) return entry.reasonTr;
  if (entry.reasonCode === 'LOW_QUALITY') {
    // M9-7b: a LOW-quality box ("Yaklaşık: kutu eksik görüldü · <first reason>") is worded here in the user's language; a run of an older matcher, or a reason this build
    // has no word for, keeps the worker's Turkish line.
    const word = entry.lowReason ? t(`editor.match.lowReason.${entry.lowReason}`, { defaultValue: '' }) : '';
    return word ? t('editor.match.why.LOW_QUALITY', { reason: word }) : entry.reasonTr;
  }
  if (entry.reasonCode === 'AUTO_SIZE' && entry.autoLoose) {
    const d = entry.candidates?.[0]?.sizeDeltaCm;
    // The difference is over the axes the scan measured (a detector box's default depth is not "42 cm off").
    const m = entry.axisMask;
    const n = d ? Math.round(Math.max(m?.[0] === false ? 0 : Math.abs(d.w), m?.[1] === false ? 0 : Math.abs(d.h), m?.[2] === false ? 0 : Math.abs(d.d))) : 0;
    return t('editor.match.why.AUTO_SIZE_loose', { n });
  }
  if (entry.reasonCode === 'AUTO_SIZE' && entry.autoAmbiguous) return t('editor.match.why.AUTO_SIZE_ambiguous');
  const key = entry.reasonCode === 'AUTO' ? `AUTO_${entry.autoBasis ?? 'photo'}` : entry.reasonCode;
  return t(`editor.match.why.${key}`);
}
