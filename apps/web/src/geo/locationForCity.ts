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
