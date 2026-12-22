import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * CV3-09 §7.4 I1: the open state is view state. No scene, validation, collision, cost or save code may read it: only files named
 * `storage*` in `editor/` or `editor/three/` (the store, the storage meshes and the storage UI) import `storageView.store`.
 * Everything else (the editor store, scene code, the API client, other apps and packages) is checked by this scan.
 */
const WEB_SRC = fileURLToPath(new URL('../', import.meta.url));
const REPO = join(WEB_SRC, '../../..');
const ROOTS = [WEB_SRC, join(REPO, 'packages'), join(REPO, 'apps/api/src'), join(REPO, 'apps/worker/src')];
const ALLOWED = /^apps\/web\/src\/editor\/(three\/)?[sS]torage[^/]*\.(ts|tsx)$/;

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return ['node_modules', 'dist', 'generated'].includes(name) ? [] : walk(path);
    return /\.(ts|tsx)$/.test(name) && !/\.(test|spec)\.(ts|tsx)$/.test(name) ? [path] : [];
  });
}
const files = ROOTS.flatMap(walk).map((path) => ({ rel: relative(REPO, path).split(sep).join('/'), text: readFileSync(path, 'utf8') }));
const importsStore = (text: string) => /(?:from|import)\s*\(?\s*['"][^'"]*storageView\.store['"]/.test(text);

describe('storageView.store import guard', () => {
  it('finds the files it is about', () => {
    const rels = files.map((f) => f.rel);
    expect(rels).toContain('apps/web/src/editor/storageView.store.ts');
    expect(rels).toContain('apps/web/src/editor/editor.store.ts');
    expect(rels.some((r) => r.startsWith('packages/scene-engine/src/'))).toBe(true);
  });

  it('only the store, the storage meshes and the storage UI import it', () => {
    const offenders = files.filter((f) => importsStore(f.text) && !ALLOWED.test(f.rel)).map((f) => f.rel);
    expect(offenders).toEqual([]);
  });

  it('the importers are the storage files this part wrote', () => {
    const importers = files.filter((f) => importsStore(f.text)).map((f) => f.rel);
    expect(importers).toEqual(expect.arrayContaining(['apps/web/src/editor/three/StorageItemMesh.tsx', 'apps/web/src/editor/StorageOpenButton.tsx']));
  });

  it('the guard itself rejects an outside importer', () => {
    expect(importsStore("import { useStorageView } from '../storageView.store';")).toBe(true);
    expect(ALLOWED.test('apps/web/src/editor/validate.ts')).toBe(false);
    expect(ALLOWED.test('apps/web/src/editor/three/PlacedItemMesh.tsx')).toBe(false);
  });
});
