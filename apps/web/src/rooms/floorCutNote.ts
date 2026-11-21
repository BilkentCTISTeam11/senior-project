import type { DollhouseFloorCutFailure } from '@keyif/scene-engine';
import type { HomeDetail } from './homes.api';

/** The most room names the notice lists; the rest is a count. */
const MAX_NAMES = 3;

/**
 * The rooms of a home whose floor opening could not be drawn (`Dollhouse.floorCutFailures`; their floor is shown closed), as one line for a
 * notice: the room names in the order the engine reported them (`name` is the page's own room naming), "a, b, c +2" past three.
 * `shown` limits it to the rooms the view draws. An empty string means nothing to say (no failure, or none of them is a room of the home).
 */
export function floorCutRoomNames(
  failures: readonly DollhouseFloorCutFailure[] | undefined,
  spaces: HomeDetail['spaces'],
  name: (space: HomeDetail['spaces'][number]) => string,
  shown?: ReadonlySet<string>,
): string {
  if (!failures || failures.length === 0) return '';
  const names: string[] = [];
  const seen = new Set<string>();
  for (const f of failures) {
    if (seen.has(f.spaceId) || (shown && !shown.has(f.spaceId))) continue;
    seen.add(f.spaceId);
    const space = spaces.find((s) => s.id === f.spaceId);
    if (space) names.push(name(space));
  }
  if (names.length <= MAX_NAMES) return names.join(', ');
  return `${names.slice(0, MAX_NAMES).join(', ')} +${names.length - MAX_NAMES}`;
}
