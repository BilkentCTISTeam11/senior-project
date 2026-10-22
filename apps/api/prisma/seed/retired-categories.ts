/** Shared by the frozen migration generator and the catalog seed loader. */
export const RETIRED_CATEGORY_SUCCESSORS: Readonly<Record<string, string | null>> = {
  mobilya: null,
  'masa-sandalye': 'masalar',
  'calisma-odasi': 'calisma-masasi',
};
