import { fold } from './target-resolver';

/**
 * RD-4 fix (env `AI_ROOM_COMPLETENESS=on`, FULL_ROOM): the user's scope, read deterministically from the request text. Completeness
 * (the server backfill and the "complete room" prompt) must never override it:
 *  - `excludedCategories`: categories the user forbade ("TV ünitesi ve perde ekleme", "no curtains", "halı istemiyorum");
 *  - `keptSurfaces`: surfaces the user wants untouched ("duvara dokunma", "zemini koru", "keep the floor");
 *  - `narrow`: the request names only particular items ("sadece bir halı öner", "only a rug") and is not a whole-room design.
 * Conservative: only clear matches act. Clauses are split on sentence punctuation and verb-bounded commas, categories come from an
 * explicit Turkish/English phrase dictionary (longest-match, inflection-bounded), privative `-siz/-suz` double negations and verbal
 * nouns (`kaplama`, `boyama`, ...) are respected, and attribute-qualified negations ("kırmızı halı istemiyorum", "duvarlar koyu
 * olmasın") do not ban the whole category or lock the surface. The brief's own typed `excluded` field (the model's reading) is merged
 * on top by {@link mergeScope}; this parse is the safety net that does not depend on the model.
 */
export type SurfaceTarget = 'FLOOR' | 'WALL' | 'CEILING';

export interface UserScope {
  excludedCategories: ReadonlySet<string>;
  keptSurfaces: ReadonlySet<SurfaceTarget>;
  narrow: boolean;
  /** Explicit whole-room (re)design cue in the user text ("salonu tasarla", "odayı baştan tasarla", "komple yenile", "design the room"). */
  wholeRoom: boolean;
}

const tokensOf = (text: string): string[] => fold(text.replace(/['’`]/g, '')).split(/[^\p{L}\p{N}]+/u).filter(Boolean);

// ── Turkish inflection-bounded & English word matchers ─────────────────────────────────────────────────────────────

const VOWELS = /[aeiuo]$/;
/**
 * Closed set of folded Turkish noun inflectional suffixes (case, plural, possessive, instrumental). Deliberately omits bare `-n`
 * (blocks `kombi` -> `kombin`), bare `-ma/-me` (blocks `boya` -> `boyama`), and `-nde/-nden/-ne/-ni` without `s` buffer (blocks
 * `hali` -> `halinde`/`halinden`/`haline`/`halini`).
 */
const TR_VOWEL_SUFFIX = /^(?:|y?[iu]|y?[ae]|n[iu]n|d[ae]n?|t[ae]n?|l[ae]r(?:[iu]|[ae]|d[ae]n?|[iu]n|l[ae]|im[iu]?|imiz[iu]?)?|s[iu](?:n[iu]|n[ae]|nd[ae]n?|n[iu]n)?|y?l[ae]|m(?:[iu]|iz[iu]?)?|n[iu]z[iu]?)$/;
const TR_CONS_SUFFIX = /^(?:|[iu]|[ae]|[iu]n|d[ae]n?|t[ae]n?|l[ae]r(?:[iu]|[ae]|d[ae]n?|[iu]n|l[ae]|im[iu]?|imiz[iu]?)?|l[ae]|[iu]m(?:[iu]|[ae]|iz[iu]?)?|[iu]n[iu]z[iu]?|[iu]n[iu]|[iu]n[ae]|[iu]nd[ae]n?)$/;
const TR_SOFT_SUFFIX = /^(?:[iu]|[ae]|[iu]n|[iu]m(?:[iu]|[ae]|iz[iu]?)?|[iu]n[iu]z[iu]?|[iu]n[iu]|[iu]n[ae]|[iu]nd[ae]n?)$/;
const TR_PRIVATIVE = /(?:siz|suz)$/;

const soften = (root: string): string | null => {
  if (root.endsWith('k')) return `${root.slice(0, -1)}g`;
  if (root.endsWith('p')) return `${root.slice(0, -1)}b`;
  if (root.endsWith('t')) return `${root.slice(0, -1)}d`;
  return null;
};

/** Match one folded token against a folded Turkish noun root (inflection-bounded, with privative `-siz/-suz` detection). */
function matchTrWord(token: string, root: string): { ok: boolean; privative: boolean } {
  if (token === root) return { ok: true, privative: false };
  if (token.length >= root.length + 3 && TR_PRIVATIVE.test(token)) {
    const base = token.slice(0, -3);
    if (base === root || (root.length >= 4 && base === `${root}i`) || (root.length >= 4 && base === `${root}u`)) {
      return { ok: true, privative: true };
    }
  }
  const vowelFinal = VOWELS.test(root);
  if (token.startsWith(root)) {
    const rest = token.slice(root.length);
    if ((vowelFinal ? TR_VOWEL_SUFFIX : TR_CONS_SUFFIX).test(rest)) return { ok: true, privative: false };
  }
  if (!vowelFinal) {
    const soft = soften(root);
    if (soft && token.startsWith(soft) && TR_SOFT_SUFFIX.test(token.slice(soft.length))) {
      return { ok: true, privative: false };
    }
  }
  return { ok: false, privative: false };
}

/** Whole-word English noun match (singular + regular plurals). */
function matchEnWord(token: string, word: string): boolean {
  if (token === word || token === `${word}s` || token === `${word}es`) return true;
  if (word.endsWith('y') && token === `${word.slice(0, -1)}ies`) return true;
  if (word.endsWith('f') && token === `${word.slice(0, -1)}ves`) return true;
  return false;
}

// ── Explicit category dictionary (longest phrases first; every slug is in CATEGORY_SLUGS) ──────────────────────────

interface PhraseEntry {
  slugs: readonly string[];
  lang: 'tr' | 'en';
  words: readonly string[];
  /** For `duvar boyasi`: require explicit possessive/case suffix on the last word so bare `duvar boya` / `duvar boyama` never fires. */
  requireSuffix?: boolean;
}

const rawEntries = (
  list: readonly (readonly [readonly string[], 'tr' | 'en', string, boolean?])[],
): PhraseEntry[] =>
  list
    .map(([slugs, lang, phrase, requireSuffix]) => ({ slugs, lang, words: phrase.split(' '), requireSuffix }))
    .sort((a, b) => b.words.length - a.words.length);

/** Exposed for tests to verify every slug belongs to `CATEGORY_SLUGS`. */
export const SCOPE_CATEGORY_PHRASES: readonly PhraseEntry[] = rawEntries([
  // Multi-word Turkish phrases (checked before single-word fallbacks and before `surfaceAt`)
  [['tv-unitesi'], 'tr', 'tv unite'],
  [['tv-unitesi'], 'tr', 'tv sehpa'],
  [['tv-unitesi'], 'tr', 'televizyon unite'],
  [['yan-sehpa'], 'tr', 'yan sehpa'],
  [['yan-sehpa'], 'tr', 'zigon sehpa'],
  [['sehpa'], 'tr', 'orta sehpa'],
  [['yemek-masasi'], 'tr', 'yemek masa'],
  [['calisma-masasi'], 'tr', 'calisma masa'],
  [['calisma-masasi'], 'tr', 'ofis masa'],
  [['makyaj-masasi'], 'tr', 'makyaj masa'],
  [['toplanti-masasi'], 'tr', 'toplanti masa'],
  [['masa-lambasi'], 'tr', 'masa lamba'],
  [['lambader'], 'tr', 'ayakli lamba'],
  [['calisma-koltugu'], 'tr', 'calisma koltuk'],
  [['calisma-koltugu'], 'tr', 'ofis koltuk'],
  [['armut-koltuk'], 'tr', 'armut koltuk'],
  [['moduler-kanepe'], 'tr', 'moduler kanepe'],
  [['sandalye'], 'tr', 'yemek sandalye'],
  [['misafir-sandalyesi'], 'tr', 'misafir sandalye'],
  [['tabure'], 'tr', 'bar tabure'],
  [['bar-arabasi'], 'tr', 'bar araba'],
  [['yatak-basligi'], 'tr', 'yatak baslik'],
  [['duvar-rafi'], 'tr', 'duvar raf'],
  [['duvar-saati'], 'tr', 'duvar saat'],
  [['duvar-aplik'], 'tr', 'duvar aplik'],
  [['duvar-kagidi'], 'tr', 'duvar kagit'],
  [['boya'], 'tr', 'duvar boya', true],
  [['tavan-vantilatoru'], 'tr', 'tavan vantilator'],
  [['led-serit'], 'tr', 'led serit'],
  [['ray-spot'], 'tr', 'ray spot'],
  [['panel-armatur'], 'tr', 'panel armatur'],
  [['perde'], 'tr', 'fon perde'],
  [['perde'], 'tr', 'tul perde'],
  [['stor'], 'tr', 'stor perde'],
  [['gardirop'], 'tr', 'elbise dolap'],
  [['mutfak-dolabi'], 'tr', 'mutfak dolap'],
  [['lavabo-dolabi'], 'tr', 'lavabo dolap'],
  [['aynali-dolap'], 'tr', 'aynali dolap'],
  [['kutu-sepet'], 'tr', 'cop kutu'],
  [['bulasik-makinesi'], 'tr', 'bulasik makine'],
  [['camasir-makinesi'], 'tr', 'camasir makine'],
  [['kurutma-makinesi'], 'tr', 'kurutma makine'],
  [['su-sebili'], 'tr', 'su sebil'],
  [['ses-sistemi'], 'tr', 'ses sistem'],
  [['yazi-tahtasi'], 'tr', 'yazi tahta'],
  [['bolme-paneli'], 'tr', 'bolme panel'],
  [['bahce-mobilyasi'], 'tr', 'bahce mobilya'],
  [['cocuk-karyolasi'], 'tr', 'cocuk karyola'],

  // Multi-word English phrases
  [['tv-unitesi'], 'en', 'tv unit'],
  [['tv-unitesi'], 'en', 'tv stand'],
  [['tv-unitesi'], 'en', 'tv console'],
  [['tv-unitesi'], 'en', 'media console'],
  [['sehpa'], 'en', 'coffee table'],
  [['yan-sehpa'], 'en', 'side table'],
  [['yan-sehpa'], 'en', 'end table'],
  [['yemek-masasi'], 'en', 'dining table'],
  [['calisma-masasi'], 'en', 'study desk'],
  [['calisma-masasi'], 'en', 'office desk'],
  [['calisma-masasi'], 'en', 'writing desk'],
  [['makyaj-masasi'], 'en', 'dressing table'],
  [['makyaj-masasi'], 'en', 'vanity table'],
  [['toplanti-masasi'], 'en', 'meeting table'],
  [['toplanti-masasi'], 'en', 'conference table'],
  [['komodin'], 'en', 'bedside table'],
  [['sandalye'], 'en', 'dining chair'],
  [['calisma-koltugu'], 'en', 'office chair'],
  [['calisma-koltugu'], 'en', 'desk chair'],
  [['misafir-sandalyesi'], 'en', 'guest chair'],
  [['tabure'], 'en', 'bar stool'],
  [['bar-arabasi'], 'en', 'bar cart'],
  [['armut-koltuk'], 'en', 'bean bag'],
  [['lambader'], 'en', 'floor lamp'],
  [['lambader'], 'en', 'standing lamp'],
  [['masa-lambasi'], 'en', 'table lamp'],
  [['masa-lambasi'], 'en', 'desk lamp'],
  [['plafonyer'], 'en', 'ceiling light'],
  [['plafonyer'], 'en', 'flush mount'],
  [['avize-sarkit'], 'en', 'pendant light'],
  [['avize-sarkit'], 'en', 'pendant lamp'],
  [['duvar-aplik'], 'en', 'wall sconce'],
  [['duvar-aplik'], 'en', 'wall lamp'],
  [['led-serit'], 'en', 'led strip'],
  [['ray-spot'], 'en', 'track light'],
  [['duvar-rafi'], 'en', 'wall shelf'],
  [['duvar-saati'], 'en', 'wall clock'],
  [['tavan-vantilatoru'], 'en', 'ceiling fan'],
  [['tablo'], 'en', 'wall art'],
  [['ayakkabilik-portmanto'], 'en', 'shoe rack'],
  [['ayakkabilik-portmanto'], 'en', 'shoe cabinet'],
  [['ayakkabilik-portmanto'], 'en', 'coat rack'],
  [['vitrin'], 'en', 'display cabinet'],
  [['stor'], 'en', 'roller blind'],
  [['klima'], 'en', 'air conditioner'],
  [['davlumbaz'], 'en', 'range hood'],
  [['camasir-makinesi'], 'en', 'washing machine'],
  [['bolme-paneli'], 'en', 'room divider'],
  [['ranza'], 'en', 'bunk bed'],

  // Single-word Turkish entries
  [['kanepe'], 'tr', 'kanepe'],
  [['koltuk'], 'tr', 'koltuk'],
  [['berjer'], 'tr', 'berjer'],
  [['puf'], 'tr', 'puf'],
  [['puf'], 'tr', 'bench'],
  [['sehpa'], 'tr', 'sehpa'],
  [['yan-sehpa'], 'tr', 'zigon'],
  [['yemek-masasi'], 'tr', 'masa'],
  [['sandalye'], 'tr', 'sandalye'],
  [['tabure'], 'tr', 'tabure'],
  [['yatak'], 'tr', 'yatak'],
  [['komodin'], 'tr', 'komodin'],
  [['gardirop'], 'tr', 'gardirop'],
  [['gardirop'], 'tr', 'gardrop'],
  [['sifonyer'], 'tr', 'sifonyer'],
  [['kitaplik'], 'tr', 'kitaplik'],
  [['duvar-rafi'], 'tr', 'raf'],
  [['vitrin'], 'tr', 'vitrin'],
  [['ayakkabilik-portmanto'], 'tr', 'ayakkabilik'],
  [['ayakkabilik-portmanto'], 'tr', 'portmanto'],
  [['konsol-dresuar'], 'tr', 'konsol'],
  [['konsol-dresuar'], 'tr', 'dresuar'],
  [['dolap'], 'tr', 'dolap'],
  [['avize-sarkit'], 'tr', 'avize'],
  [['avize-sarkit'], 'tr', 'sarkit'],
  [['plafonyer'], 'tr', 'plafonyer'],
  [['spot'], 'tr', 'spot'],
  [['lambader'], 'tr', 'lambader'],
  [['duvar-aplik'], 'tr', 'aplik'],
  [['lambader', 'masa-lambasi'], 'tr', 'lamba'],
  [['hali'], 'tr', 'hali'],
  [['hali'], 'tr', 'kilim'],
  [['perde'], 'tr', 'perde'],
  [['perde'], 'tr', 'tul'],
  [['stor'], 'tr', 'stor'],
  [['stor'], 'tr', 'jaluzi'],
  [['ayna'], 'tr', 'ayna'],
  [['tablo'], 'tr', 'tablo'],
  [['tablo'], 'tr', 'cerceve'],
  [['bitki'], 'tr', 'bitki'],
  [['bitki'], 'tr', 'saksi'],
  [['vazo-obje'], 'tr', 'vazo'],
  [['kutu-sepet'], 'tr', 'sepet'],
  [['televizyon'], 'tr', 'televizyon'],
  [['televizyon'], 'tr', 'tv'],
  [['monitor'], 'tr', 'monitor'],
  [['ses-sistemi'], 'tr', 'hoparlor'],
  [['buzdolabi'], 'tr', 'buzdolabi'],
  [['firin'], 'tr', 'firin'],
  [['ocak'], 'tr', 'ocak'],
  [['davlumbaz'], 'tr', 'davlumbaz'],
  [['mikrodalga'], 'tr', 'mikrodalga'],
  [['supurge'], 'tr', 'supurge'],
  [['klima'], 'tr', 'klima'],
  [['petek'], 'tr', 'petek'],
  [['petek'], 'tr', 'radyator'],
  [['kombi'], 'tr', 'kombi'],
  [['termosifon'], 'tr', 'termosifon'],
  [['vantilator'], 'tr', 'vantilator'],
  [['klozet'], 'tr', 'klozet'],
  [['dusakabin'], 'tr', 'dusakabin'],
  [['kuvet'], 'tr', 'kuvet'],
  [['havlupan'], 'tr', 'havlupan'],
  [['batarya'], 'tr', 'batarya'],
  [['batarya'], 'tr', 'musluk'],
  [['lavabo'], 'tr', 'lavabo'],
  [['tezgah'], 'tr', 'tezgah'],
  [['evye'], 'tr', 'evye'],
  [['semsiye-tente'], 'tr', 'semsiye'],
  [['semsiye-tente'], 'tr', 'tente'],
  [['cocuk-karyolasi'], 'tr', 'karyola'],
  [['ranza'], 'tr', 'ranza'],
  [['besik'], 'tr', 'besik'],
  [['kapi'], 'tr', 'kapi'],
  [['pencere'], 'tr', 'pencere'],
  [['boya'], 'tr', 'boya'],
  [['parke'], 'tr', 'parke'],
  [['parke'], 'tr', 'laminat'],
  [['fayans'], 'tr', 'fayans'],
  [['fayans'], 'tr', 'seramik'],

  // Single-word English entries
  [['kanepe'], 'en', 'sofa'],
  [['kanepe'], 'en', 'couch'],
  [['kanepe'], 'en', 'settee'],
  [['berjer'], 'en', 'armchair'],
  [['berjer'], 'en', 'wingchair'],
  [['puf'], 'en', 'pouf'],
  [['puf'], 'en', 'ottoman'],
  [['puf'], 'en', 'footstool'],
  [['calisma-masasi'], 'en', 'desk'],
  [['sandalye'], 'en', 'chair'],
  [['tabure'], 'en', 'stool'],
  [['yatak'], 'en', 'bed'],
  [['komodin'], 'en', 'nightstand'],
  [['gardirop'], 'en', 'wardrobe'],
  [['gardirop'], 'en', 'closet'],
  [['sifonyer'], 'en', 'dresser'],
  [['yatak-basligi'], 'en', 'headboard'],
  [['kitaplik'], 'en', 'bookcase'],
  [['kitaplik'], 'en', 'bookshelf'],
  [['duvar-rafi'], 'en', 'shelf'],
  [['konsol-dresuar'], 'en', 'console'],
  [['konsol-dresuar'], 'en', 'sideboard'],
  [['dolap'], 'en', 'cabinet'],
  [['dolap'], 'en', 'cupboard'],
  [['avize-sarkit'], 'en', 'chandelier'],
  [['avize-sarkit'], 'en', 'pendant'],
  [['spot'], 'en', 'spotlight'],
  [['duvar-aplik'], 'en', 'sconce'],
  [['lambader', 'masa-lambasi'], 'en', 'lamp'],
  [['hali'], 'en', 'rug'],
  [['hali'], 'en', 'carpet'],
  [['perde'], 'en', 'curtain'],
  [['perde'], 'en', 'drape'],
  [['perde'], 'en', 'drapery'],
  [['stor'], 'en', 'blind'],
  [['ayna'], 'en', 'mirror'],
  [['tablo'], 'en', 'painting'],
  [['tablo'], 'en', 'picture'],
  [['tablo'], 'en', 'artwork'],
  [['bitki'], 'en', 'plant'],
  [['vazo-obje'], 'en', 'vase'],
  [['kutu-sepet'], 'en', 'basket'],
  [['televizyon'], 'en', 'television'],
  [['buzdolabi'], 'en', 'fridge'],
  [['buzdolabi'], 'en', 'refrigerator'],
  [['firin'], 'en', 'oven'],
  [['ocak'], 'en', 'stove'],
  [['ocak'], 'en', 'cooktop'],
  [['bulasik-makinesi'], 'en', 'dishwasher'],
  [['mikrodalga'], 'en', 'microwave'],
  [['kurutma-makinesi'], 'en', 'dryer'],
  [['supurge'], 'en', 'vacuum'],
  [['petek'], 'en', 'radiator'],
  [['vantilator'], 'en', 'fan'],
  [['klozet'], 'en', 'toilet'],
  [['dusakabin'], 'en', 'shower'],
  [['kuvet'], 'en', 'bathtub'],
  [['lavabo'], 'en', 'sink'],
  [['tezgah'], 'en', 'countertop'],
  [['kapi'], 'en', 'door'],
  [['pencere'], 'en', 'window'],
  [['duvar-kagidi'], 'en', 'wallpaper'],
  [['parke'], 'en', 'parquet'],
  [['parke'], 'en', 'laminate'],
  [['fayans'], 'en', 'tile'],
]);

function matchCategoryAt(tokens: readonly string[], i: number): { slugs: readonly string[]; len: number; privative: boolean } | null {
  for (const entry of SCOPE_CATEGORY_PHRASES) {
    const n = entry.words.length;
    if (i + n > tokens.length) continue;
    let ok = true;
    let privative = false;
    for (let k = 0; k < n; k++) {
      const tok = tokens[i + k]!;
      const pat = entry.words[k]!;
      if (entry.lang === 'en') {
        if (k === n - 1 ? !matchEnWord(tok, pat) : tok !== pat) { ok = false; break; }
      } else if (k === n - 1) {
        if (entry.requireSuffix && tok === pat) { ok = false; break; }
        const m = matchTrWord(tok, pat);
        if (!m.ok) { ok = false; break; }
        privative = m.privative;
      } else if (tok !== pat) {
        ok = false; break;
      }
    }
    if (ok) return { slugs: entry.slugs, len: n, privative };
  }
  return null;
}

// ── Surfaces (excludes compound wall/ceiling objects and parquet material) ─────────────────────────────────────────

const TR_WALL_ITEM_HEAD = /^(raf|saat|apli|kagi|boyas)/;
const TR_CEILING_ITEM_HEAD = /^(vantilator|lamba|armatur|aydinlatma|spot|avize)/;
const EN_WALL_ITEM_HEAD = new Set(['shelf', 'shelves', 'clock', 'clocks', 'sconce', 'sconces', 'art', 'lamp', 'lamps', 'light', 'lights', 'mirror', 'mirrors', 'unit', 'units', 'cabinet', 'cabinets']);
const EN_CEILING_ITEM_HEAD = new Set(['fan', 'fans', 'light', 'lights', 'lamp', 'lamps', 'fixture', 'fixtures']);
const EN_FLOOR_ITEM_HEAD = new Set(['lamp', 'lamps']);

function surfaceAt(tokens: readonly string[], i: number): SurfaceTarget | null {
  const w = tokens[i]!;
  const next = tokens[i + 1] ?? '';
  const duvar = matchTrWord(w, 'duvar');
  if (duvar.ok && !duvar.privative && !TR_WALL_ITEM_HEAD.test(next)) return 'WALL';
  const zemin = matchTrWord(w, 'zemin');
  if (zemin.ok && !zemin.privative) return 'FLOOR';
  const tavan = matchTrWord(w, 'tavan');
  if (tavan.ok && !tavan.privative && !TR_CEILING_ITEM_HEAD.test(next)) return 'CEILING';
  if ((w === 'wall' || w === 'walls') && !EN_WALL_ITEM_HEAD.has(next)) return 'WALL';
  if ((w === 'floor' || w === 'floors' || w === 'flooring') && !EN_FLOOR_ITEM_HEAD.has(next)) return 'FLOOR';
  if ((w === 'ceiling' || w === 'ceilings') && !EN_CEILING_ITEM_HEAD.has(next)) return 'CEILING';
  return null;
}

interface Mention {
  start: number;
  end: number;
  cats: readonly string[];
  surface: SurfaceTarget | null;
  privative: boolean;
}

function scanMentions(tokens: readonly string[], from: number, to: number): Mention[] {
  const out: Mention[] = [];
  const endBound = Math.min(tokens.length, to);
  for (let i = Math.max(0, from); i < endBound; i++) {
    const cat = matchCategoryAt(tokens, i);
    // Multi-word category phrase takes precedence over `surfaceAt` (so "duvar rafı", "duvar kağıdı", "tavan vantilatörü", "floor lamp" are never misread as surfaces).
    if (cat && cat.len > 1 && i + cat.len <= endBound) {
      out.push({ start: i, end: i + cat.len, cats: cat.slugs, surface: null, privative: cat.privative });
      i += cat.len - 1;
      continue;
    }
    const surf = surfaceAt(tokens, i);
    if (surf) {
      out.push({ start: i, end: i + 1, cats: [], surface: surf, privative: false });
      continue;
    }
    if (cat && cat.len === 1) {
      // Bare `boya` preceded by a surface/room/colour word is the imperative verb "paint!", not the paint category.
      if (cat.slugs.length === 1 && cat.slugs[0] === 'boya' && tokens[i] === 'boya' && isBoyaVerb(tokens, i)) continue;
      out.push({ start: i, end: i + 1, cats: cat.slugs, surface: null, privative: cat.privative });
    }
  }
  return out;
}

// ── Negation, verbal noun, positive stop, and attribute vocabularies ───────────────────────────────────────────────

/** Turkish negations of an "add / want" verb (folded). */
const NEG_ADD = /^(ekleme|eklemeyin|eklemeyiniz|eklemesin|istemiyorum|istemiyoruz|istemiyor|istemem|istemeyiz|olmasin|olmasinlar|koyma|koymayin|yerlestirme|yerlestirmeyin|onerme|onermeyin|alma|almayin|kullanma|kullanmayin|gerekmiyor|gerekmez)$/;
/** Turkish "leave it alone" words (folded); valid for surfaces (and `parke` -> FLOOR). Bare `kaplama` is omitted (verbal noun). */
const NEG_TOUCH = /^(dokunma|dokunmayin|dokunmayiniz|degistirme|degistirmeyin|degismesin|boyama|boyamayin|yenileme|yenilemeyin|kaplamayin|kaplamayiniz|koru|koruyun|korunsun|kalsin|kalsinlar|aynen)$/;
/** Additional Turkish negations that cancel a privative `-siz/-suz` double negation ("perdesiz kalmasın", "perdesiz değil"). */
const NEG_DOUBLE = /^(degil|kalmasin|kalmasinlar|olmamali|olmamalidir|yapma|yapmayin|yapmayiniz|yapmasin)$/;
/** `-ma/-me` words that can be Turkish verbal nouns when followed by a positive/governing word. */
const BARE_MA_ME = /^(ekleme|koyma|yerlestirme|onerme|alma|kullanma|dokunma|degistirme|boyama|yenileme)$/;
const VERBAL_NOUN_NEXT = /^(olsun|olsunlar|yap(?!ma(?:$|y|sin))\w*|istiyorum|isterim|istiyoruz|istiyor|ed\w*|et(?!me(?:$|y|sin))\w*|lazim|gerekli|oner(?!me(?:$|y|sin))\w*|sec\w*|icin|ile|tarz\w*|model\w*|renk\w*|islem\w*|plan\w*|dahil|var|olabilir)$/;
/** Surface action verbal nouns that make a following `yapma`/`yapmayin` a surface keep ("duvara kaplama yapma"). */
const SURFACE_ACTION_NOUN = /^(kaplama|boyama|yenileme|degistirme|degisiklik|degisim|tadilat|badana)$/;
const YAPMA = /^(yapma|yapmayin|yapmayiniz|yapmasin)$/;

/** Unambiguous Turkish positive verbs or clause-breakers that stop a backward negation walk (and end a Turkish clause before a comma). */
const POSITIVE = /^(ekle|ekleyin|eklesin|ekler|ekleyelim|oner|onerin|onerelim|olsun|olsunlar|olabilir|koy|koyun|koyalim|yap|yapin|yapalim|istiyorum|isterim|istiyoruz|yerlestir|yerlestirin|yerlestirelim|yenile|yenileyin|yenileyelim|tasarla|tasarlayin|tasarlayalim|degistir|degistirin|degistirelim|al|alin|alalim|boyayin|boyayalim|boyayiniz|boyansin|kapla|kaplayin|kaplayalim|dose|doseyin|doseyelim|lazim|gerekli|sec|secin|secelim|bul|bulun|bulalim|kullan|kullanin|kullanalim|ama|fakat|ancak|lakin|but|however|though)$/;
const LIST_JOINERS = new Set(['ve', 'veya', 'ya', 'ile', 'ne']);

/** `boya` at `i` is the imperative verb "paint!" when preceded by an object/modifier token (not a list joiner), e.g. "duvarı boya". */
const isBoyaVerb = (tokens: readonly string[], i: number): boolean => i > 0 && !LIST_JOINERS.has(tokens[i - 1]!);

const isTrPositiveStop = (tokens: readonly string[], i: number): boolean => {
  const w = tokens[i]!;
  return POSITIVE.test(w) || (w === 'boya' && isBoyaVerb(tokens, i));
};

const isActiveNegAdd = (tokens: readonly string[], i: number): boolean =>
  NEG_ADD.test(tokens[i]!) && !(BARE_MA_ME.test(tokens[i]!) && tokens[i + 1] !== undefined && VERBAL_NOUN_NEXT.test(tokens[i + 1]!));

const isActiveNegTouch = (tokens: readonly string[], i: number): boolean => {
  const w = tokens[i]!;
  if (NEG_TOUCH.test(w)) return !(BARE_MA_ME.test(w) && tokens[i + 1] !== undefined && VERBAL_NOUN_NEXT.test(tokens[i + 1]!));
  return YAPMA.test(w) && i > 0 && SURFACE_ACTION_NOUN.test(tokens[i - 1]!);
};

/**
 * Tokens allowed between a noun mention and `olmasın` for existential negation ("perde hiç olmasın", "halı da olmasın").
 * Anything else (colour, size, material, style, degree like `koyu`, `çok`, `siyah`, `küçük`) marks a predicative attribute constraint.
 */
const OLMASIN_FILLERS = new Set([
  've', 'veya', 'ya', 'da', 'de', 'ile', 'ne', 'hic', 'hicbir', 'lutfen', 'kesinlikle', 'asla', 'artik',
  'bir', 'herhangi', 'yeni', 'ek', 'ekstra', 'baska', 'fazla',
  'burada', 'buraya', 'odada', 'odaya', 'salonda', 'salona', 'evde', 'eve',
  'kaplama', 'boyama', 'yenileme', 'degistirme', 'degisikligi', 'degisiklik', 'tadilat',
]);

/** Attribute words (colour, tone, size, shape, material, pattern, style, age) that qualify a noun rather than banning its whole category. */
const ATTRIBUTE_WORDS = new Set([
  // Turkish colours & tones
  'kirmizi', 'siyah', 'beyaz', 'mavi', 'yesil', 'sari', 'turuncu', 'mor', 'pembe', 'gri', 'bej', 'krem',
  'kahverengi', 'kahve', 'lacivert', 'bordo', 'turkuaz', 'hardal', 'kiremit', 'antrasit', 'fume', 'ekru',
  'fildisi', 'kum', 'mercan', 'opal', 'pirinc', 'tas', 'terracotta', 'lila', 'haki', 'pudra', 'mint',
  'petrol', 'vizon', 'taba', 'altin', 'gumus', 'bakir', 'bronz', 'krom', 'kirik', 'bal', 'dogal',
  'koyu', 'acik', 'pastel', 'canli', 'soluk', 'parlak', 'mat', 'renk', 'renkli', 'renkte',
  // Turkish size & shape
  'kucuk', 'buyuk', 'dev', 'mini', 'genis', 'dar', 'uzun', 'kisa', 'yuksek', 'alcak', 'kalin', 'ince',
  'agir', 'hafif', 'kare', 'yuvarlak', 'oval', 'dikdortgen', 'kose', 'koseli', 'duz', 'ucgen',
  'tekli', 'ikili', 'uclu', 'dortlu', 'cok',
  // Turkish materials & textures
  'ahsap', 'tahta', 'mese', 'ceviz', 'cam', 'metal', 'demir', 'celik', 'deri', 'suni', 'kumas', 'kadife',
  'keten', 'yun', 'pamuk', 'plastik', 'mermer', 'granit', 'hasir', 'rattan', 'bambu', 'pelus', 'tuylu',
  'shaggy', 'desenli', 'cicekli', 'cizgili', 'dokulu', 'lake', 'mdf', 'sunta', 'saten', 'ipek', 'blackout',
  'karartma', 'pileli',
  // Turkish styles & condition
  'klasik', 'modern', 'minimalist', 'rustik', 'iskandinav', 'sandinavyan', 'endustriyel', 'bohem',
  'country', 'japandi', 'vintage', 'retro', 'avangart', 'avangard', 'geleneksel', 'eski', 'antik', 'antika',
  'ucuz', 'pahali', 'gosterisli', 'sade', 'abartili', 'tasli', 'kristal', 'varakli', 'oymali', 'tarz',
  'tarzi', 'tarzda', 'tarzinda', 'tip', 'tipi', 'model', 'modeli',
  // English colours, tones, size, shape, materials, styles
  'red', 'black', 'white', 'blue', 'green', 'yellow', 'orange', 'purple', 'pink', 'grey', 'gray', 'beige',
  'cream', 'brown', 'navy', 'burgundy', 'turquoise', 'mustard', 'anthracite', 'ivory', 'gold', 'silver',
  'brass', 'copper', 'bronze', 'chrome', 'dark', 'light', 'bright', 'pale', 'glossy', 'matte', 'colorful',
  'colourful', 'colored', 'coloured',
  'small', 'tiny', 'large', 'big', 'huge', 'oversized', 'wide', 'narrow', 'long', 'short', 'tall', 'low',
  'thick', 'thin', 'heavy', 'lightweight', 'square', 'round', 'rectangular', 'corner', 'curved', 'bulky', 'compact',
  'wood', 'wooden', 'oak', 'walnut', 'glass', 'iron', 'steel', 'leather', 'fabric', 'velvet', 'linen',
  'wool', 'cotton', 'plastic', 'marble', 'ceramic', 'wicker', 'plush', 'patterned', 'floral', 'striped',
  'textured', 'sheer', 'pleated', 'faux',
  'classic', 'scandinavian', 'industrial', 'boho', 'bohemian', 'traditional', 'old', 'antique', 'cheap',
  'expensive', 'ornate', 'fancy', 'plain', 'crystal', 'carved', 'styled', 'style',
]);

const isAttributeWord = (token: string): boolean =>
  ATTRIBUTE_WORDS.has(token) || /^(renkli|renkte|desenli|cicekli|cizgili|tarzda|tarzinda|modeli|modelli)$/.test(token);

const ATTR_BARRIER = new Set(['ve', 'veya', 'ya', 'or', 'and', 'no', 'without', 'avoid', 'skip', 'exclude', 'excluding', 'except', 'dont', 'never', 'not', 'ama', 'fakat', 'ancak', 'but']);
const ATTR_SKIP = new Set(['bir', 'a', 'an', 'the', 'any', 'very', 'too', 'cok', 'fazla']);

/** True when an attribute word modifies the mention starting at `mentionStart` (within `[bound, mentionStart)`). */
function hasAttributiveQualifier(tokens: readonly string[], mentionStart: number, bound: number): boolean {
  let looked = 0;
  for (let k = mentionStart - 1; k >= bound && looked < 3; k--) {
    const w = tokens[k]!;
    if (ATTR_BARRIER.has(w) || isTrPositiveStop(tokens, k)) break;
    if (isAttributeWord(w)) return true;
    if (ATTR_SKIP.has(w)) continue;
    looked += 1;
  }
  return false;
}

// ── English verbs & clause splitting ───────────────────────────────────────────────────────────────────────────────

const EN_ADD_VERB = new Set(['add', 'put', 'place', 'include', 'want', 'need', 'use', 'install', 'buy', 'suggest', 'recommend', 'propose', 'plan']);
const EN_TOUCH_VERB = new Set(['touch', 'change', 'replace', 'repaint', 'redo', 'alter', 'paint', 'remove', 'renew', 'modify', 'redecorate']);
const EN_KEEP_VERB = new Set(['keep', 'leave', 'preserve', 'retain']);
const EN_NOUN_LEAD = new Set(['avoid', 'skip', 'exclude', 'excluding', 'except', 'no', 'without']);
const EN_WITHOUT_MOVE_GERUND = new Set(['moving', 'rearranging', 'relocating', 'shifting', 'disturbing', 'repositioning']);
const EN_WITHOUT_TOUCH_GERUND = new Set(['touching', 'changing', 'replacing', 'altering', 'painting', 'repainting', 'redoing', 'renewing', 'modifying', 'redecorating']);
const EN_STOP = new Set(['but', 'however', 'though', 'instead']);
const EN_CLAUSE_VERB = new Set([...EN_ADD_VERB, ...EN_TOUCH_VERB, ...EN_KEEP_VERB, ...EN_NOUN_LEAD, 'dont', 'never', 'redesign', 'design', 'furnish', 'decorate']);

/** Positive item-request verbs/nouns used to detect a single requested item without a whole-room cue. */
const TR_ITEM_REQUEST = /^(?:oner(?:in|iniz|elim|ir(?:sin|siniz|misin|misiniz)?|ebilir(?:sin|siniz|misin|misiniz)?|i(?:si|ler|leri)?)?|ekle(?:yin|yiniz|yelim|r(?:sin|siniz|misin|misiniz)?|yebilir(?:sin|siniz|misin|misiniz)?)?|sec(?:in|iniz|elim|er(?:sin|siniz|misin|misiniz)?|ebilir(?:sin|siniz|misin|misiniz)?|enek(?:ler|leri)?)?|bul(?:un|unuz|alim|ur(?:sun|sunuz|musun|musunuz)?|abilir(?:sin|siniz|misin|misiniz)?)?|koy(?:un|unuz|alim|ar(?:sin|siniz|misin|misiniz)?|abilir(?:sin|siniz|misin|misiniz)?)?|yerlestir(?:in|iniz|elim|ir(?:sin|siniz|misin|misiniz)?|ebilir(?:sin|siniz|misin|misiniz)?)?|goster(?:in|iniz|elim|ir(?:sin|siniz|misin|misiniz)?|ebilir(?:sin|siniz|misin|misiniz)?)?|ver(?:in|iniz|elim|ir(?:sin|siniz|misin|misiniz)?|ebilir(?:sin|siniz|misin|misiniz)?)?|istiyorum|isterim|istiyoruz|lazim|gerekli|tavsiye(?:si|ler|leri)?)$/;
const TR_WITHOUT_ADVERB = /^(?:tasimadan|dokunmadan|oynatmadan|degistirmeden|bozmadan|kaldirmadan|ellemeden)$/;
const TR_LOC_POST = /^(?:altina|altinda|yanina|yaninda|ustune|ustunde|uzerine|uzerinde|onune|onunde|arkasina|arkasinda|karsisina|karsisinda|yakinina|yakininda|dibine|dibinde|ortasina|ortasinda|basina|basinda)$/;
const TR_SURFACE_CHANGE_VERB = /^(?:boyayin|boyayalim|boyayiniz|boyansin|kapla|kaplayin|kaplayalim|dose|doseyin|doseyelim|degistir|degistirin|degistirelim|yenile|yenileyin|yenileyelim)$/;
const EN_ITEM_REQUEST_VERB = new Set(['suggest', 'recommend', 'propose', 'add', 'put', 'place', 'pick', 'choose', 'find', 'get', 'give', 'show', 'want', 'need']);
const EN_ITEM_REQUEST_NOUN = new Set(['suggestion', 'suggestions', 'recommendation', 'recommendations']);
const EN_LOC_PREP = new Set(['under', 'near', 'beside', 'behind', 'next', 'between', 'above', 'on', 'in', 'opposite', 'facing', 'for', 'by', 'around', 'over', 'across', 'against', 'toward', 'towards', 'along', 'with']);

const WALK_BACK = 8;
const WINDOW_EN = 8;

const LIMITERS = new Set(['sadece', 'yalnizca', 'yalniz', 'only', 'just']);
const TR_CLAUSE_START = new Set(['sadece', 'yalnizca', 'yalniz', 'ama', 'fakat', 'ancak', 'lakin']);
const TR_EXTRA_CLAUSE_END = /^(degil|tasima|tasimayin|yeter|yeterli|yapma|yapmayin|yapmayiniz|yapmasin|kalmasin|kalmasinlar|unutma|unutmayin)$/;

function hasTrClauseEnd(tokens: readonly string[]): boolean {
  for (let i = 0; i < tokens.length; i++) {
    const w = tokens[i]!;
    if (isTrPositiveStop(tokens, i) || isActiveNegAdd(tokens, i) || isActiveNegTouch(tokens, i) || TR_EXTRA_CLAUSE_END.test(w)) return true;
    if (w === 'oldugu' && tokens[i + 1] === 'gibi') return true;
  }
  return false;
}

function hasEnClauseStart(tokens: readonly string[]): boolean {
  if (tokens.length === 0) return false;
  if (tokens[0] === 'not' || tokens[0] === 'but' || tokens[0] === 'however' || LIMITERS.has(tokens[0]!)) return true;
  for (let i = 0; i < Math.min(tokens.length, 3); i++) {
    const w = tokens[i]!;
    if (EN_CLAUSE_VERB.has(w)) return true;
    if (w === 'do' && tokens[i + 1] === 'not') return true;
  }
  return false;
}

/**
 * Splits text into sentences (`. ; ! ? \n`), then splits on `,` whenever a clause-completing Turkish verb precedes the comma or an
 * English verb / clause starter follows it. Comma-separated item lists ("Perde, halı ve TV ünitesi ekleme", "Don't add a TV unit,
 * rug, or curtains") stay merged in one clause.
 */
function clausesOf(text: string): string[][] {
  const clauses: string[][] = [];
  for (const sentence of text.split(/[.;!?\n]+/u).map((s) => s.trim()).filter(Boolean)) {
    const segs = sentence.split(/,/u).map(tokensOf).filter((t) => t.length > 0);
    for (let k = 0; k < segs.length; k++) {
      const seg = segs[k]!;
      const prev = clauses[clauses.length - 1];
      if (k > 0 && prev && !hasTrClauseEnd(prev) && !hasEnClauseStart(seg) && !TR_CLAUSE_START.has(seg[0]!)) {
        prev.push(...seg);
      } else {
        clauses.push([...seg]);
      }
    }
  }
  return clauses;
}

// ── Whole-room cues ────────────────────────────────────────────────────────────────────────────────────────────────

const WHOLE_PHRASES: readonly (readonly string[])[] = [
  ['komple'], ['tum', 'oda'], ['tum', 'salon'], ['butun', 'oda'], ['butun', 'salon'], ['tum', 'ev'], ['butun', 'ev'],
  ['whole', 'room'], ['entire', 'room'], ['full', 'room'], ['everything'], ['her', 'sey'], ['bastan'], ['sifirdan'],
  ['yeniden', 'tasarla'], ['yeniden', 'duzenle'], ['yeniden', 'dekore'], ['yeniden', 'dose'], ['from', 'scratch'],
];

const hasPhrase = (tokens: readonly string[], phrase: readonly string[]): boolean =>
  tokens.some((_, i) => phrase.every((w, k) => (k === phrase.length - 1 ? tokens[i + k]?.startsWith(w) : tokens[i + k] === w)));

const TR_ROOM_WORD = /^(salon|oda|mutfa|banyo|antre|koridor)|^ev(?:i|e|de|den|im|imi|ime|imiz|imizi|in|ini)?$/;
const TR_WHOLE_VERB = /^(tasarla(?!ma(?:$|y|sin))\w*|yenile(?!me(?:$|y|sin))\w*|duzenle(?!me(?:$|y|sin))\w*|dekore|dose(?!me(?:$|y|sin))\w*)$/;
const EN_ROOM_WORD = new Set(['room', 'bedroom', 'bathroom', 'kitchen', 'livingroom', 'office', 'studio', 'hallway', 'apartment', 'home', 'house', 'space', 'lounge', 'study', 'entryway', 'foyer']);
const EN_WHOLE_VERB = new Set(['design', 'redesign', 'furnish', 'decorate', 'redecorate', 'redo', 'makeover', 'renovate']);

function hasWholeRoomCue(clause: readonly string[]): boolean {
  if (WHOLE_PHRASES.some((p) => hasPhrase(clause, p))) return true;
  if (clause.some((w, i) => w.startsWith('redesign') && clause[i - 1] !== 'dont' && clause[i - 1] !== 'not' && clause[i - 1] !== 'never')) return true;
  if (clause.some((w) => TR_ROOM_WORD.test(w)) && clause.some((w) => TR_WHOLE_VERB.test(w))) return true;
  if (clause.some((w) => EN_ROOM_WORD.has(w)) && clause.some((w, i) => EN_WHOLE_VERB.has(w) && clause[i - 1] !== 'dont' && clause[i - 1] !== 'not' && clause[i - 1] !== 'never')) return true;
  return false;
}

function clauseHasExclusionOrKeep(t: readonly string[]): boolean {
  for (let i = 0; i < t.length; i++) {
    const w = t[i]!;
    if (w === 'degil' || isActiveNegAdd(t, i) || isActiveNegTouch(t, i)) return true;
    if (w === 'oldugu' && t[i + 1] === 'gibi') return true;
    if (w === 'dont' || w === 'never' || (w === 'do' && t[i + 1] === 'not')) return true;
    if (EN_KEEP_VERB.has(w)) return true;
    if (EN_NOUN_LEAD.has(w)) {
      if (w === 'without' && EN_WITHOUT_MOVE_GERUND.has(t[i + 1] ?? '')) continue;
      return true;
    }
    if (w === 'unchanged' || (w === 'as' && t[i + 1] === 'is')) return true;
  }
  return false;
}

// ── Main parser ────────────────────────────────────────────────────────────────────────────────────────────────────

export function parseUserScope(text: string | undefined): UserScope {
  const cats = new Set<string>();
  const surfaces = new Set<SurfaceTarget>();
  const requestedItemGroups = new Set<string>();
  let hasPositiveSurfaceAction = false;
  let narrow = false;
  let wholeCue = false;

  for (const t of clausesOf(text ?? '')) {
    if (hasWholeRoomCue(t)) wholeCue = true;

    // 1. Privative `-siz/-suz` handling (Finding #1): "perdesiz olsun" excludes `perde`; "perdesiz olmasın" is a double negation (wanted).
    const allMentions = scanMentions(t, 0, t.length);
    for (const m of allMentions) {
      if (!m.privative) continue;
      let negated = false;
      for (let k = m.end; k < t.length; k++) {
        if (isTrPositiveStop(t, k)) break;
        if (isActiveNegAdd(t, k) || isActiveNegTouch(t, k) || NEG_DOUBLE.test(t[k]!)) { negated = true; break; }
      }
      if (!negated) for (const c of m.cats) cats.add(c);
    }

    // 2. Turkish and English negations & keep verbs within the clause.
    for (let i = 0; i < t.length; i++) {
      const w = t[i]!;

      // Turkish: "<mentions> ... <negation>" (backward walk to the nearest positive verb).
      const isAdd = isActiveNegAdd(t, i);
      const isTouch = isActiveNegTouch(t, i);
      if (isAdd || isTouch) {
        let start = i;
        while (start > 0 && i - start < WALK_BACK && !isTrPositiveStop(t, start - 1)) start -= 1;
        const found = scanMentions(t, start, i);
        const isOlmasin = w === 'olmasin' || w === 'olmasinlar';
        const covered = new Set<number>();
        for (const m of found) for (let k = m.start; k < m.end; k++) covered.add(k);

        for (const m of found) {
          if (m.privative) continue; // double negation ("perdesiz olmasın", "halısız istemiyorum")
          if (isOlmasin) {
            let hasPredicate = false;
            for (let k = m.end; k < i; k++) {
              if (!covered.has(k) && !OLMASIN_FILLERS.has(t[k]!)) { hasPredicate = true; break; }
            }
            if (hasPredicate) continue; // attribute predicate ("Duvarlar koyu olmasın", "Kanepe siyah olmasın")
          }
          if (isAdd && hasAttributiveQualifier(t, m.start, start)) continue; // "Siyah sehpa istemiyorum", "Kırmızı halı istemiyorum"
          if (m.surface) surfaces.add(m.surface);
          if (isAdd) {
            for (const c of m.cats) cats.add(c);
          } else if (isTouch && m.cats.includes('parke')) {
            surfaces.add('FLOOR');
          }
        }
      }

      // Turkish: "<surface|parke> olduğu gibi".
      if (w === 'oldugu' && t[i + 1] === 'gibi') {
        for (const m of scanMentions(t, Math.max(0, i - 3), i)) {
          if (m.surface) surfaces.add(m.surface);
          if (m.cats.includes('parke')) surfaces.add('FLOOR');
        }
      }

      // English: "don't add X", "do not touch the walls", "no X", "without X", "avoid X".
      const doNot = w === 'do' && t[i + 1] === 'not';
      if (w === 'dont' || w === 'never' || doNot || EN_NOUN_LEAD.has(w)) {
        const next = i + (doNot ? 2 : 1);
        const limit = (w === 'no' || w === 'without') ? 4 : WINDOW_EN;
        let end = next;
        while (end < t.length && end - next < limit) {
          const tok = t[end]!;
          if (EN_STOP.has(tok)) break;
          if (end > next && (EN_CLAUSE_VERB.has(tok) || (tok === 'do' && t[end + 1] === 'not'))) break;
          end += 1;
        }
        const verb = t[next] ?? '';
        const found = scanMentions(t, next, end);
        if (w === 'without' && EN_WITHOUT_MOVE_GERUND.has(verb)) {
          // Movement/rearranging constraint ("without moving existing furniture / the sofa"): never excludes categories.
        } else if (EN_TOUCH_VERB.has(verb) || (w === 'without' && EN_WITHOUT_TOUCH_GERUND.has(verb))) {
          for (const m of found) {
            if ((verb === 'paint' || verb === 'repaint' || verb === 'painting' || verb === 'repainting') && t.slice(m.end, m.end + 2).some(isAttributeWord)) continue;
            if (m.surface) surfaces.add(m.surface);
            if (m.cats.includes('parke')) surfaces.add('FLOOR');
          }
        } else if (EN_ADD_VERB.has(verb) || EN_NOUN_LEAD.has(w)) {
          for (const m of found) {
            if (hasAttributiveQualifier(t, m.start, next)) continue; // "No dark curtains", "Don't add a red rug"
            for (const c of m.cats) cats.add(c);
            if ((w === 'no' || w === 'without') && m.surface) surfaces.add(m.surface);
          }
        }
      }

      // English: "keep the floor", "leave the walls as they are".
      if (EN_KEEP_VERB.has(w) && t[i - 1] !== 'dont' && t[i - 1] !== 'not') {
        let end = i + 1;
        while (end < t.length && end - (i + 1) < 5) {
          const tok = t[end]!;
          if (EN_STOP.has(tok) || EN_CLAUSE_VERB.has(tok) || (tok === 'do' && t[end + 1] === 'not')) break;
          end += 1;
        }
        for (const m of scanMentions(t, i + 1, end)) {
          if (m.surface) surfaces.add(m.surface);
          if (m.cats.includes('parke')) surfaces.add('FLOOR');
        }
      }

      // English post-nominal: "floor unchanged", "walls stay", "floor as is".
      const own = surfaceAt(t, i);
      if (own && (t[i + 1] === 'unchanged' || t[i + 1] === 'stays' || t[i + 1] === 'stay' || (t[i + 1] === 'as' && t[i + 2] === 'is'))) {
        surfaces.add(own);
      }
    }

    // 3. Per-clause scope limiter (Finding #3): "sadece / yalnızca / only / just" + category/surface; "<category> yeter".
    const clauseNegOrKeep = clauseHasExclusionOrKeep(t);
    for (let i = 0; i < t.length; i++) {
      const w = t[i]!;
      if (LIMITERS.has(w)) {
        if (t[i - 1] === 'not' || t[i - 1] === 'dont' || clauseNegOrKeep) continue;
        const found = scanMentions(t, i + 1, i + 5).filter((m) => !m.privative);
        if (found.length > 0) narrow = true;
      }
      if ((w === 'yeter' || w === 'yeterli') && t[i + 1] !== 'degil') {
        const found = scanMentions(t, Math.max(0, i - 3), i).filter((m) => !m.privative && m.cats.length > 0);
        if (found.length > 0) narrow = true;
      }

      // 4. Positive requested items & surface actions (for single-requested-item narrow detection when no whole-room cue).
      // Turkish: "<mentions> ... <request verb/noun>" (walk backward stopping at clause/locative/negation boundaries).
      if (TR_ITEM_REQUEST.test(w)) {
        let start = i;
        while (start > 0 && i - start < WALK_BACK) {
          const prev = t[start - 1]!;
          if (isTrPositiveStop(t, start - 1) || isActiveNegAdd(t, start - 1) || isActiveNegTouch(t, start - 1)
            || TR_EXTRA_CLAUSE_END.test(prev) || TR_WITHOUT_ADVERB.test(prev) || TR_LOC_POST.test(prev)) break;
          start -= 1;
        }
        for (const m of scanMentions(t, start, i)) {
          if (m.privative) continue;
          if (m.cats.length > 0) requestedItemGroups.add(m.cats.join('|'));
          else if (m.surface) hasPositiveSurfaceAction = true;
        }
      }
      // Turkish positive surface change ("duvarı boya", "zemini değiştir").
      if (TR_SURFACE_CHANGE_VERB.test(w) || (w === 'boya' && isBoyaVerb(t, i))) {
        let start = i;
        while (start > 0 && i - start < WALK_BACK) {
          const prev = t[start - 1]!;
          if (isTrPositiveStop(t, start - 1) || isActiveNegAdd(t, start - 1) || isActiveNegTouch(t, start - 1)
            || TR_EXTRA_CLAUSE_END.test(prev) || TR_WITHOUT_ADVERB.test(prev)) break;
          start -= 1;
        }
        if (scanMentions(t, start, i).some((m) => m.surface !== null)) hasPositiveSurfaceAction = true;
      }

      // English: positive request verb ("suggest a rug", "I'd like a lamp") or noun ("rug suggestion").
      const isEnNegated = t[i - 1] === 'dont' || t[i - 1] === 'not' || t[i - 1] === 'never' || t[i - 1] === 'without'
        || (t[i - 1] === 'to' && (t[i - 2] === 'want' || t[i - 2] === 'need') && (t[i - 3] === 'dont' || t[i - 3] === 'not' || t[i - 3] === 'never'));
      const isIdLike = w === 'like' && (t[i - 1] === 'id' || t[i - 1] === 'would' || t[i - 1] === 'wed');
      if ((EN_ITEM_REQUEST_VERB.has(w) || isIdLike) && !isEnNegated) {
        let end = i + 1;
        let sawMention = false;
        while (end < t.length && end - (i + 1) < WINDOW_EN) {
          const tok = t[end]!;
          if (EN_STOP.has(tok) || EN_CLAUSE_VERB.has(tok) || (tok === 'do' && t[end + 1] === 'not')) break;
          if (sawMention && EN_LOC_PREP.has(tok)) break;
          if (matchCategoryAt(t, end) || surfaceAt(t, end)) sawMention = true;
          end += 1;
        }
        for (const m of scanMentions(t, i + 1, end)) {
          if (m.privative) continue;
          if (m.cats.length > 0) requestedItemGroups.add(m.cats.join('|'));
          else if (m.surface) hasPositiveSurfaceAction = true;
        }
      } else if (EN_ITEM_REQUEST_NOUN.has(w) && !isEnNegated) {
        const start = Math.max(0, i - 4);
        for (const m of scanMentions(t, start, i)) {
          if (m.privative) continue;
          if (m.cats.length > 0) requestedItemGroups.add(m.cats.join('|'));
        }
      } else if (EN_TOUCH_VERB.has(w) && !isEnNegated) {
        let end = i + 1;
        while (end < t.length && end - (i + 1) < WINDOW_EN) {
          const tok = t[end]!;
          if (EN_STOP.has(tok) || EN_CLAUSE_VERB.has(tok) || (tok === 'do' && t[end + 1] === 'not')) break;
          end += 1;
        }
        if (scanMentions(t, i + 1, end).some((m) => m.surface !== null)) hasPositiveSurfaceAction = true;
      }
    }
  }

  // A single positively requested item with no whole-room cue, no category exclusions, and no surface-change action is narrow/specific.
  if (!narrow && !wholeCue && cats.size === 0 && !hasPositiveSurfaceAction && requestedItemGroups.size === 1) {
    narrow = true;
  }
  if (narrow && wholeCue) narrow = false;
  return { excludedCategories: cats, keptSurfaces: surfaces, narrow, wholeRoom: wholeCue };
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
    wholeRoom: text.wholeRoom,
  };
}
