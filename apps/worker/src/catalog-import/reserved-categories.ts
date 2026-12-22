import { isConfigModuleCategorySlug } from '@keyif/scene-schema';

/**
 * CV3-01b §3.4: the configurable-module leaves (`mutfak-modulu`, `dolap-modulu`) hold platform template products only, so the catalogue importer never
 * files a product there (the seed and attach gates already admit canonical leaves only; this is the last check before
 * the category lookup, and a DB trigger refuses it at commit too).
 */
export function assertImportableCategory(slug: string): string {
  if (isConfigModuleCategorySlug(slug))
    throw new Error(`catalog import: category ${slug} is reserved for configurable template products`);
  return slug;
}
