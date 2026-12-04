import type { ComparativeAmount } from '@keyif/scene-engine';

/**
 * S1.2.1: the ONE TR+EN vocabulary of vague movement amounts. The A5 relations prompt prints it (`AMOUNT_GUIDANCE`) and the
 * deterministic readers (`amountOfBrief`, used by the compatibility fallback and the replay) match the same words, so the prompt
 * and the code can never drift apart. Words are written ASCII-folded ("cok az", not "çok az"); `foldBrief` folds a brief the same way.
 * Live baseline 2026-12-04: Turkish "biraz" was answered `slight` (wrong): the table below says "little" and the prompt now says so.
 */
export const AMOUNT_VOCABULARY: readonly { amount: ComparativeAmount; tr: readonly string[]; en: readonly string[]; /** Display text (with diacritics) for the prompt. */ trText: string; enText: string }[] = [
  { amount: 'slight', tr: ['cok az', 'azicik', 'hafifce', 'birazcik'], en: ['very slightly', 'a tiny bit', 'tiny', 'barely'],
    trText: 'çok az, azıcık, hafifçe', enText: 'very slightly, a tiny bit' },
  { amount: 'little', tr: ['biraz', 'az'], en: ['a little', 'a bit', 'slightly', 'a touch'],
    trText: 'biraz, az', enText: 'a little, a bit, slightly' },
  { amount: 'significant', tr: ['cok daha', 'epey', 'belirgin sekilde', 'iyice'], en: ['significantly', 'a lot', 'much', 'substantially'],
    trText: 'epey, çok daha, belirgin şekilde, iyice', enText: 'much, significantly, a lot' },
];

/** Lower-case, strip diacritics and map dotless i (the same folding every deterministic brief reader uses). */
export const foldBrief = (brief: string): string => brief.toLowerCase().normalize('NFKD').replace(/\p{M}/gu, '').replaceAll('ı', 'i');

const wordRe = (phrase: string): RegExp => new RegExp(`\\b${phrase.replace(/\s+/g, '\\s+')}\\b`);
/** Order matters: the strongest words are tested first ("cok az" before "az", "very slightly" before "slightly"). */
const AMOUNT_ORDER: readonly ComparativeAmount[] = ['slight', 'significant', 'little'];
const AMOUNT_RES: readonly [ComparativeAmount, RegExp][] = AMOUNT_ORDER.map((amount) => {
  const entry = AMOUNT_VOCABULARY.find((v) => v.amount === amount)!;
  return [amount, new RegExp([...entry.tr, ...entry.en].map((p) => wordRe(p).source).join('|'))];
});

/** The vague amount a brief states ("default" when it names none). `text` is already folded. */
export function amountOfFolded(text: string): ComparativeAmount {
  return AMOUNT_RES.find(([, re]) => re.test(text))?.[0] ?? 'default';
}
export const amountOfBrief = (brief: string): ComparativeAmount => amountOfFolded(foldBrief(brief));

/** The prompt sentence for the A5 relations stage (shared by `relationsPrefix` and the repair prefix). Pinned by the prompt spec. */
export const AMOUNT_GUIDANCE = `Vague degree words map to "amount": ${AMOUNT_VOCABULARY.map((v) => `"${v.amount}" for ${v.trText} / ${v.enText}`).join('; ')}; no degree word means null (the default step). "biraz" is "little", never "slight".`;
