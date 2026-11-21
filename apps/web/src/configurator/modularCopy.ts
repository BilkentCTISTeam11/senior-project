import type { ModularSystemKind } from '@keyif/scene-schema';

/**
 * MOD-9c §4: the text keys whose wording names the sofa. A STORAGE system reads the same path under `modularStorage.`
 * ("Raf sistemini sil", "Renk (tüm raf sistemi)", …); every other kind keeps the original key, so sofa copy is unchanged.
 */
export const STORAGE_COPY_KEYS: readonly string[] = [
  'configurator.loading',
  'configurator.finish.group',
  'configurator.canvas.alt',
  'configurator.canvas.altNoSize',
  'editor.modular.lastModule',
  'editor.modular.toolbar',
  'editor.modular.toolbarHint',
  'editor.modular.deleteTitle',
  'editor.modular.deleteBody',
  'editor.modular.deleteGroupGuests',
  'editor.modular.removeGroup',
  'editor.modular.sheetTitle',
  'editor.modular.sheetUnavailable',
  'editor.modular.failed',
  'placement.systemSofa',
  'placement.sofa',
];

const STORAGE_KEYS = new Set(STORAGE_COPY_KEYS);

/** The text key of `key` for a system of `kind` (unknown kind = the sofa wording). */
export function modularCopyKey(key: string, kind: ModularSystemKind | null | undefined): string {
  return kind === 'STORAGE' && STORAGE_KEYS.has(key) ? `modularStorage.${key}` : key;
}

/** `modularCopyKey` bound to one kind: `t(copy('editor.modular.removeGroup'))`. */
export const modularCopy =
  (kind: ModularSystemKind | null | undefined) =>
  (key: string): string =>
    modularCopyKey(key, kind);

/** Whether a kind's revisions are lifted off the floor plan (W × D × H in the configurator): only STORAGE in v1. */
export const showsHeight = (kind: ModularSystemKind | null | undefined): boolean => kind === 'STORAGE';
