/**
 * The photo model's version names a deployment may configure. One list each for the env schema (`env.schema.ts`) and the config
 * façade (`app-config.service.ts`), so the two cannot disagree: a version the schema takes and the façade does not know would
 * silently run other rules. No imports here (the env schema loads before anything else).
 */

/** `PHOTO_MODEL_DETAILED_PROMPT_VERSION`: every value that parses, in the order of the versions (`detailedPromptOrder`). */
export const DETAILED_PROMPT_VERSION_SETTINGS = ['sc-3', 'sc-4a', 'sc-4b', 'sc-4c', 'sc-4d', 'sc-4e', 'sc-4f', 'sc-4h', 'sc-5a', 'sc-5b', 'sc-5e', 'sc-5f', 'sc-5g', 'sc-5h'] as const;
/** OC-31: those that prune: they refuse the start while DETAILED is on and are ignored (the default is read) while it is off. */
export const DETAILED_PROMPT_VERSIONS_PRUNING = ['sc-3', 'sc-4a', 'sc-4b'] as const;
/** The versions whose materials come from the library (OC-30 step 2): they need the finish `f4` on every stack. */
export const DETAILED_PROMPT_VERSIONS_NEEDING_F4: readonly string[] = ['sc-4h', 'sc-5e', 'sc-5f', 'sc-5g', 'sc-5h'];
/** The versions production pairs with the swatch content guard: `f3`, or `f4`, which has it too. */
export const DETAILED_PROMPT_VERSIONS_NEEDING_F3: readonly string[] = ['sc-4f', 'sc-5a'];
export const DETAILED_PROMPT_VERSION_DEFAULT = 'sc-4f';
type Pruning = (typeof DETAILED_PROMPT_VERSIONS_PRUNING)[number];
/** A version a new DETAILED run can be enrolled with. */
export type DetailedPromptVersionSetting = Exclude<(typeof DETAILED_PROMPT_VERSION_SETTINGS)[number], Pruning>;

export const FINISH_VERSION_SETTINGS = ['f1', 'f2', 'f3', 'f4'] as const;
export type FinishVersionSetting = (typeof FINISH_VERSION_SETTINGS)[number];

const isPruning = (value: string): value is Pruning => (DETAILED_PROMPT_VERSIONS_PRUNING as readonly string[]).includes(value);

/**
 * The version new DETAILED runs get: the setting, or the default when it is absent or (OC-31) a pruning one. Any other value
 * throws: a version this build does not know must never run as another one.
 */
export function detailedPromptVersionOf(value: unknown): DetailedPromptVersionSetting {
  if (value === undefined) return DETAILED_PROMPT_VERSION_DEFAULT;
  const known = DETAILED_PROMPT_VERSION_SETTINGS.find((version) => version === value);
  if (known === undefined) throw new Error(`PHOTO_MODEL_DETAILED_PROMPT_VERSION: this build does not know the version ${JSON.stringify(value)}`);
  return isPruning(known) ? DETAILED_PROMPT_VERSION_DEFAULT : known;
}

/** The finish version new DETAILED rounds are recorded with: the setting, `f1` when it is absent; an unknown value throws. */
export function finishVersionOf(value: unknown): FinishVersionSetting {
  if (value === undefined) return 'f1';
  const known = FINISH_VERSION_SETTINGS.find((version) => version === value);
  if (known === undefined) throw new Error(`PHOTO_MODEL_FINISH_VERSION: this build does not know the version ${JSON.stringify(value)}`);
  return known;
}
