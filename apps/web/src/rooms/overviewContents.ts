import { useState } from 'react';
import type { HomeContents } from '@keyif/scene-engine';
import { useHomeContents } from './homes.api';
import type { OverviewState } from './overviewStage';

/**
 * P3-3e-3 S3: the furniture boxes for the home overview, from its stage. Fetched only while a level or room stage is shown and only
 * for the chosen level (vision section 4: the building and outside stages load no interiors). Leaving for the outside asks for nothing
 * and keeps handing on the last level's answer, so the boxes fade out with the stage's `contents` fraction instead of vanishing at the
 * first frame; the outside never starts a request. `enabled` is the page's kill switch (`?boxes=0`). `undefined`: no boxes (not asked
 * yet, loading, a 404 from an older API, an error): the views draw none and show nothing about it.
 */
export function useOverviewContents(homeId: string | undefined, state: OverviewState | null, enabled = true): HomeContents | undefined {
  const chosen = state && state.stage !== 'out' ? state.levelId : null;
  const [kept, setKept] = useState<string | null>(chosen);
  if (chosen && chosen !== kept) setKept(chosen);
  const query = useHomeContents(homeId, chosen ?? kept, enabled && chosen !== null);
  return query.data ?? undefined;
}
