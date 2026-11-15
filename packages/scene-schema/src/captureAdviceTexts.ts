import en from './captureAdviceTexts.en.json';
import tr from './captureAdviceTexts.tr.json';

/**
 * OC-09 S1: the one text per key of `captureAdviceKeys()` and language, kept here once for the web and the phone. A
 * client merges a language's tree under `captureAdvice` in its own i18n resources at init and keeps no `captureAdvice`
 * entry in its own locale files. The trees have the nested shape the keys imply (`{ CODE, part: {…}, band: {…},
 * route: {…}, blocker: {…}, slot: {…} }`).
 *
 * These are sentences a vendor reads: they never hold a score, a number, a flaw or a model name (the package test
 * checks it), and the owner reads the Turkish file before a release that shows them.
 */
export interface CaptureAdviceTextTree {
  [key: string]: string | CaptureAdviceTextTree;
}

export const CAPTURE_ADVICE_TEXTS: { readonly tr: CaptureAdviceTextTree; readonly en: CaptureAdviceTextTree } = { tr, en };

/**
 * OC-07 07e: the sentences proposed for `CAPTURE_PROPOSED_ADVICE_CODES`, for the owner's reading. NOT merged by any client
 * and not part of `CAPTURE_ADVICE_TEXTS`; they move into the JSON files once he has read them (see `captureAdvice.ts`).
 */
export const CAPTURE_PROPOSED_ADVICE_TEXTS: { readonly tr: Readonly<Record<string, string>>; readonly en: Readonly<Record<string, string>> } = {
  tr: {
    SIDE_NOT_SHOT: 'Ürünün bir tarafı çekilmemiş görünüyor; modelde o taraf doğru olmayabilir. O tarafı da çekebiliyorsanız yeniden çekin.',
  },
  en: {
    SIDE_NOT_SHOT: 'One side of the product seems not to have been shot; the model may not be right on that side. If you can shoot that side too, shoot again.',
  },
};
