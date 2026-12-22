import en from '../src/i18n/en.json' with { type: 'json' };
import tr from '../src/i18n/tr.json' with { type: 'json' };
import { type Lang } from './routes.ts';

export type Dict = typeof tr;

// en.json must have the same shape; the type check here and test/pages.test.ts (key-by-key) keep them in step.
const DICTS: Record<Lang, Dict> = { tr, en };

export function dict(lang: Lang): Dict {
  return DICTS[lang];
}
