/**
 * The label of a payload entry in the active language (presets only have a Turkish label). MOD-8: its own module so the
 * shop's series card picks a finish label without importing the configurator logic (and the scene engine).
 */
export const labelOf = (entry: { labelTr: string; labelEn?: string }, language: string): string =>
  language.startsWith('en') && entry.labelEn ? entry.labelEn : entry.labelTr;
