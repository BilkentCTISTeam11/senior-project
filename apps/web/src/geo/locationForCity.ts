const fold = (value: string) => value.trim().toLocaleLowerCase('tr');

/** The vendor store to show for the user's chosen city: the one in that city when there is one, else the first. */
export function locationForCity<T extends { city: string }>(
  locations: readonly T[],
  city: string | null | undefined,
): T | undefined {
  if (city) {
    const wanted = fold(city);
    const match = locations.find((location) => fold(location.city) === wanted);
    if (match) return match;
  }
  return locations[0];
}

/**
 * LOC-05: the city to filter Discover by. The chosen city when some store is there (returned in the stores' own
 * spelling), else undefined, so a user whose city has no store yet sees the whole catalogue instead of an empty page.
 */
export function cityWithStores(city: string | null | undefined, citiesWithStores: readonly string[]): string | undefined {
  if (!city) return undefined;
  const wanted = fold(city);
  return citiesWithStores.find((candidate) => fold(candidate) === wanted);
}
