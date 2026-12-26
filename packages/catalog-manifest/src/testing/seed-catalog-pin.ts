/**
 * `seed/catalog.json` pins for tests.
 *
 * The frozen selections (revision 2 and 3, `data/selection-r2.json` / `data/selection-r3.json`) cite the catalogue at
 * `CITED_SEED_CATALOG_SHA256`, the bytes the A09 run read on 2026-10-25. Those selections stay byte-identical: their
 * digests are pinned by the reviewed A09 report, revision 4 and the recorded import batches, so a re-freeze would cut
 * that chain.
 *
 * On 2026-11-30 the owner had every credential removed from the seed (the demo vendors' `password` fields). That edit
 * was then the only difference: the cited bytes with the three `"password": …,` lines deleted were exactly the live file
 * (checked when the edit was made; the cited copy is not kept, since it holds the removed values). The live file is
 * pinned by `SEED_CATALOG_SHA256`, and what the selections actually derive from it (canonical leaves, colour facets)
 * is recomputed from the live file by the tests.
 *
 * On 2026-12-24 two demo lamps (`minik-seramik-masa-lambasi`, `cizgi-pirinc-duvar-apligi`) moved to the approved demo vendor
 * `mera-form` (`vendorSlug` and `externalUrl` only, z8tj1hg572): their old vendor is PENDING, so nobody could see them.
 */
export const CITED_SEED_CATALOG_SHA256 =
  '462385fdc50af587a824499572eb18b575832ea20f4f2082a0c13158f8d30cc3';

export const SEED_CATALOG_SHA256 =
  '09f06ddb3814b9f5b7329c7b9db47fa44892172b1312b5148636cd771160a6b7';

const CREDENTIAL_KEY = /pass(word|wd)?|secret|token|api[-_]?key|private[-_]?key|credential/i;

/** Every key path in the JSON value whose name looks like a credential (an empty list means none). */
export function credentialKeyPaths(value: unknown, at = '$'): string[] {
  if (Array.isArray(value)) return value.flatMap((v, i) => credentialKeyPaths(v, `${at}[${i}]`));
  if (value && typeof value === 'object')
    return Object.entries(value).flatMap(([k, v]) => [
      ...(CREDENTIAL_KEY.test(k) ? [`${at}.${k}`] : []),
      ...credentialKeyPaths(v, `${at}.${k}`),
    ]);
  return [];
}
