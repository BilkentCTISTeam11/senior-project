import { type TFunction } from 'i18next';
import { type PlacementIssue } from '@keyif/scene-engine';

/** Localised text for an engine issue; the engine's English message is the fallback. */
export function issueText(t: TFunction, issue: PlacementIssue): string {
  const key =
    issue.code === 'ITEM_OVERLAP' && issue.details?.kind === 'chair-under-table'
      ? 'editor.issues.CHAIR_UNDER_TABLE'
      : `editor.issues.${issue.code}`;
  return t(key, { ...issue.details, defaultValue: issue.message });
}
