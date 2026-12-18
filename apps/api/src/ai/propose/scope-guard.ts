import { CATEGORY_SLUGS } from './vocabulary';
import { fold, mentionAt, mentionsOf, type Mentions } from './target-resolver';

/**
 * RD-4 fix (env `AI_ROOM_COMPLETENESS=on`, FULL_ROOM): the user's scope, read deterministically from the request text. Completeness
 * (the server backfill and the "complete room" prompt) must never override it:
 *  - `excludedCategories`: categories the user forbade ("TV ünitesi ve perde ekleme", "no curtains", "halı istemiyorum");
 *  - `keptSurfaces`: surfaces the user wants untouched ("duvara dokunma", "zemini koru", "keep the floor");
 *  - `narrow`: the request names only particular items ("sadece bir halı öner", "only a rug") and is not a whole-room design.
 * Conservative: only clear matches act. A sentence-bounded backward / forward walk from a negation or keep word collects the category
 * and surface mentions it governs; a positive verb ("ekle", "olsun", "add") ends the walk. The brief's own typed `excluded` field (the
 * model's reading) is merged on top by {@link mergeScope}; this parse is the safety net that does not depend on the model.
 */
export type SurfaceTarget = 'FLOOR' | 'WALL' | 'CEILING';

export interface UserScope {
  excludedCategories: ReadonlySet<string>;
  keptSurfaces: ReadonlySet<SurfaceTarget>;
  narrow: boolean;
}

const MENTIONS: readonly { slug: string; m: Mentions }[] = CATEGORY_SLUGS.map((slug) => ({ slug, m: mentionsOf(slug) }));

const tokensOf = (sentence: string): string[] => fold(sentence.replace(/['’`]/g, '')).split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** Turkish negations of an "add / want" verb (folded). */
const NEG_ADD = /^(ekleme|eklemeyin|eklemeyiniz|eklemesin|istemiyorum|istemiyoruz|istemiyor|istemem|istemeyiz|olmasin|olmasinlar|koyma|koymayin|yerlestirme|yerlestirmeyin|onerme|onermeyin|alma|almayin|kullanma|kullanmayin|gerekmiyor|gerekmez)$/;
/** Turkish "leave it alone" words (folded); valid for surfaces. */
const NEG_TOUCH = /^(dokunma|dokunmayin|dokunmayiniz|degistirme|degistirmeyin|degismesin|boyama|boyamayin|yenileme|yenilemeyin|kaplama|kaplamayin|koru|koruyun|korunsun|kalsin|kalsinlar|aynen)$/;
/** Verbs that end a backward walk: what comes before them is governed by something else. */
const POSITIVE = /^(ekle|ekleyin|eklesin|ekler|oner|onerin|olsun|olsunlar|koy|koyun|yap|yapin|istiyorum|isterim|istiyoruz|yerlestir|yerlestirin|yenile|yenileyin|tasarla|tasarlayin|degistir|degistirin|al|ama|fakat|but|however|add|put|place|include)$/;

const surfaceOf = (token: string): SurfaceTarget | null => {
  if (/^duvar/.test(token) || token === 'wall' || token === 'walls') return 'WALL';
  if (/^zemin/.test(token) || /^parke/.test(token) || token === 'floor' || token === 'floors' || token === 'flooring') return 'FLOOR';
  if (/^tavan/.test(token) || token === 'ceiling' || token === 'ceilings') return 'CEILING';
  return null;
};

/** The categories mentioned at `i` of `tokens` (a token can match several slugs: "tv" is both tv-unitesi and televizyon). */
const categoriesAt = (tokens: readonly string[], i: number): { slugs: string[]; len: number } => {
  const slugs: string[] = []; let len = 1;
  for (const { slug, m } of MENTIONS) {
    const l = mentionAt(tokens, i, m);
    if (l > 0) { slugs.push(slug); len = Math.max(len, l); }
  }
  return { slugs, len };
};

interface Found { cats: Set<string>; surfaces: Set<SurfaceTarget> }
const fresh = (): Found => ({ cats: new Set(), surfaces: new Set() });

/** Mentions (categories and surfaces) in tokens[from, to). */
function collect(tokens: readonly string[], from: number, to: number): Found {
  const into = fresh();
  for (let i = Math.max(0, from); i < Math.min(tokens.length, to); i++) {
    const s = surfaceOf(tokens[i]!);
    if (s) into.surfaces.add(s);
    const { slugs, len } = categoriesAt(tokens, i);
    for (const slug of slugs) into.cats.add(slug);
    if (len > 1) i += len - 1;
  }
  return into;
}

const EN_ADD_VERB = new Set(['add', 'put', 'place', 'include', 'want', 'need', 'use', 'install', 'buy', 'suggest', 'recommend', 'propose', 'plan']);
const EN_TOUCH_VERB = new Set(['touch', 'change', 'replace', 'repaint', 'redo', 'alter', 'paint', 'remove', 'renew', 'modify', 'redecorate']);
const EN_KEEP_VERB = new Set(['keep', 'leave', 'preserve', 'retain']);
const EN_NOUN_LEAD = new Set(['avoid', 'skip', 'exclude', 'excluding', 'except', 'no', 'without']);
const EN_STOP = new Set(['but', 'however', 'though']);
const WALK_BACK = 8;
const WINDOW_EN = 8;

/** Sentences of the text: split at . ; ! ? and line breaks (commas and "ve" stay inside, so "TV ünitesi ve perde ekleme" is one clause). */
const sentencesOf = (text: string): string[] => text.split(/[.;!?\n]+/u).map((s) => s.trim()).filter(Boolean);

const LIMITERS = new Set(['sadece', 'yalnizca', 'yalniz', 'only', 'just']);
const WHOLE_CUES: readonly (readonly string[])[] = [
  ['komple'], ['tum', 'oda'], ['tum', 'salon'], ['butun', 'oda'], ['butun', 'salon'], ['whole', 'room'], ['entire', 'room'], ['full', 'room'], ['everything'], ['her', 'sey'],
];
const hasPhrase = (tokens: readonly string[], phrase: readonly string[]): boolean =>
  tokens.some((_, i) => phrase.every((w, k) => (k === phrase.length - 1 ? tokens[i + k]?.startsWith(w) : tokens[i + k] === w)));

export function parseUserScope(text: string | undefined): UserScope {
  const cats = new Set<string>(); const surfaces = new Set<SurfaceTarget>();
  let narrow = false;
  const all = tokensOf(text ?? '');
  for (const sentence of sentencesOf(text ?? '')) {
    const t = tokensOf(sentence);
    for (let i = 0; i < t.length; i++) {
      const w = t[i]!;
      // Turkish: "<mentions> ... <negation>" (backward walk to the nearest positive verb).
      const isAdd = NEG_ADD.test(w); const isTouch = NEG_TOUCH.test(w);
      if (isAdd || isTouch) {
        let start = i;
        while (start > 0 && i - start < WALK_BACK && !POSITIVE.test(t[start - 1]!)) start -= 1;
        const found = collect(t, start, i);
        for (const s of found.surfaces) surfaces.add(s);
        if (isAdd) for (const c of found.cats) cats.add(c);
      }
      // Turkish: "<surface> olduğu gibi".
      if (w === 'oldugu' && t[i + 1] === 'gibi') for (const s of collect(t, Math.max(0, i - 3), i).surfaces) surfaces.add(s);
      // English: "don't add X", "do not touch the walls", "no X", "without X", "avoid X".
      const doNot = w === 'do' && t[i + 1] === 'not';
      if (w === 'dont' || w === 'never' || doNot || EN_NOUN_LEAD.has(w)) {
        const next = i + (doNot ? 2 : 1);
        const limit = EN_NOUN_LEAD.has(w) && (w === 'no' || w === 'without') ? 3 : WINDOW_EN;
        let end = next;
        while (end < t.length && end - next < limit && !EN_STOP.has(t[end]!)) end += 1;
        const verb = t[next] ?? '';
        const found = collect(t, next, end);
        if (EN_TOUCH_VERB.has(verb)) for (const s of found.surfaces) surfaces.add(s);
        else if (EN_ADD_VERB.has(verb) || EN_NOUN_LEAD.has(w)) {
          for (const c of found.cats) cats.add(c);
          if (w === 'no' || w === 'without') for (const s of found.surfaces) surfaces.add(s);
        }
      }
      // English: "keep the floor", "leave the walls as they are", "floor unchanged".
      if (EN_KEEP_VERB.has(w) && t[i - 1] !== 'dont' && t[i - 1] !== 'not') for (const s of collect(t, i + 1, i + 5).surfaces) surfaces.add(s);
      const own = surfaceOf(w);
      if (own && (t[i + 1] === 'unchanged' || t[i + 1] === 'stays' || t[i + 1] === 'stay' || (t[i + 1] === 'as' && t[i + 2] === 'is'))) surfaces.add(own);
    }
  }
  // Scope limiter: "sadece / yalnızca / only / just" followed within four tokens by a category or surface; "<category> yeter".
  for (let i = 0; i < all.length; i++) {
    if (LIMITERS.has(all[i]!)) {
      const found = collect(all, i + 1, i + 5);
      if (found.cats.size > 0 || found.surfaces.size > 0) narrow = true;
    }
    if ((all[i] === 'yeter' || all[i] === 'yeterli') && collect(all, i - 3, i).cats.size > 0) narrow = true;
  }
  if (narrow && WHOLE_CUES.some((p) => hasPhrase(all, p))) narrow = false;
  return { excludedCategories: cats, keptSurfaces: surfaces, narrow };
}

/** The brief's typed `excluded` field (flag-on schema), as the model wrote it. */
export interface BriefExcludedLike {
  categories: readonly string[];
  surfaces: readonly SurfaceTarget[];
  scope: 'whole_room' | 'specific';
}

/** Union of the model's typed exclusions and the deterministic text parse: either source can only add restrictions, never lift one. */
export function mergeScope(text: UserScope, model: BriefExcludedLike | undefined): UserScope {
  if (!model) return text;
  return {
    excludedCategories: new Set([...text.excludedCategories, ...model.categories]),
    keptSurfaces: new Set([...text.keptSurfaces, ...model.surfaces]),
    narrow: text.narrow || model.scope === 'specific',
  };
}
