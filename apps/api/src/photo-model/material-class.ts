/**
 * A material's kind, read from its name (the agent names materials by what they are: `walnut`, `chenille`, `brushed steel`)
 * and, for metal, from its metallic factor. Turkish and English words; case and diacritics do not matter.
 *
 *  - `WOOD_NAME` / `FABRIC_NAME`: OC-27 B2's grain rule (`grainRuleOf`, `agent-finish.ts`), moved here unchanged so the API's
 *    main thread can read a material's kind without loading the finishing code.
 *  - `materialClassOf`: OC-27 step 2 (`sc-4b`), the embedding probe's two classes, product-neutral: `rigid` (wood, metal, stone,
 *    glass) and `soft` (fabric, leather, upholstery, foam). A name that says both, or neither, has no class.
 * Pure: no I/O.
 */

export const WOOD_NAME = /wood|walnut|oak|(^|[^a-z])ash([^a-z]|$)|beech|teak|pine|maple|cherry|birch|elm|mahogany|veneer|ahsap|ceviz|(^|[^a-z])mese([^a-z]|$)|kayin/;
export const FABRIC_NAME = /fabric|textile|upholster|chenille|velvet|boucl|linen|cotton|wool|tweed|leather|suede|kumas|kadife|keten|(^|[^a-z])deri([^a-z]|$)/;
/** Rigid materials besides wood: metal, stone, glass. */
const RIGID_NAME = /metal|steel|stainless|alumin|iron|brass|bronze|chrom|copper|nickel|zinc|gold|silver|celik|demir|pirinc|krom|bakir|stone|marble|travertine|granite|terrazzo|slate|onyx|quartz|concrete|ceramic|mermer|(^|[^a-z])tas([^a-z]|$)|beton|seramik|glass|(^|[^a-z])cam([^a-z]|$)|rattan|cane|bamboo|plywood|mdf|laminate|lacquer|plastic|acrylic/;
/** Soft materials besides fabric and leather: padding. */
const SOFT_NAME = /foam|cushion|padding|sponge|sunger|minder|dolgu/;
/** The metallic factor from which a material is metal whatever its name. */
const METALLIC = 0.9;

/** A material name as the rules read it: Turkish lower case, no diacritics, dotless i as i. */
export const normaliseMaterialName = (material: string): string =>
  material.toLocaleLowerCase('tr-TR').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/ı/g, 'i');

export type MaterialClass = 'rigid' | 'soft';

/** The class of a material (see the module's note); null when its name says neither or both. */
export function materialClassOf(material: string | null, metallic = 0): MaterialClass | null {
  const name = normaliseMaterialName(material ?? '');
  const rigid = metallic >= METALLIC || WOOD_NAME.test(name) || RIGID_NAME.test(name);
  const soft = FABRIC_NAME.test(name) || SOFT_NAME.test(name);
  return rigid === soft ? null : rigid ? 'rigid' : 'soft';
}
