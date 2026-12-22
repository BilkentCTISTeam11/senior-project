/**
 * OC-30 step 1 (architect A14): the `LibraryResolver` port the finish's caller uses to turn (material → slug) choices into
 * `AgentFinishLibraryInput`s, and its file implementation: a library export folder (`library.json` + `maps/<sha256>.<ext>`)
 * written by `scripts/matlib-export.ts` from the test database and bucket. Every map's bytes are checked against the sha256
 * the row records before use. No database and no bucket here; the database/bucket adapter is the export script (and, in
 * step 2, the loop's own resolver).
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AgentFinishLibraryInput, LibraryMaterialRow } from './library-material';

export interface LibraryMapRef { key: string; sha256: string; px: number; bytes: number; mime: string }
export interface LibraryExportRow { row: LibraryMaterialRow; maps: { colour?: LibraryMapRef; normal?: LibraryMapRef; mr?: LibraryMapRef } }
export interface LibraryExport { libraryVersion: string; exportedAt: string; rows: LibraryExportRow[] }

/** One material's choice: the GLB material (slot), the row's slug, and the optional scale and quarter turn. */
export interface LibraryChoice { material: string; slug: string; scale?: number; rotationDeg?: 0 | 90 }

export interface LibraryResolver {
  readonly libraryVersion: string;
  resolve(choices: readonly LibraryChoice[]): AgentFinishLibraryInput[];
}

/** The file name a map is exported under (its sha256 and the extension of its type). */
export const exportedMapName = (ref: Pick<LibraryMapRef, 'sha256' | 'mime'>): string => `${ref.sha256}.${ref.mime === 'image/png' ? 'png' : 'jpg'}`;

const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

/** The file resolver over an export folder. Throws on an unknown slug or a map whose bytes do not match its sha256. */
export function fileLibraryResolver(dir: string): LibraryResolver {
  const data = JSON.parse(readFileSync(join(dir, 'library.json'), 'utf8')) as LibraryExport;
  const bySlug = new Map(data.rows.map((entry) => [entry.row.slug, entry]));
  const read = (ref: LibraryMapRef | undefined): Uint8Array | undefined => {
    if (!ref) return undefined;
    const path = join(dir, 'maps', exportedMapName(ref));
    if (!existsSync(path)) throw new Error(`library map missing: ${path}`);
    const bytes = new Uint8Array(readFileSync(path));
    if (sha256(bytes) !== ref.sha256) throw new Error(`library map sha256 mismatch: ${path}`);
    return bytes;
  };
  return {
    libraryVersion: data.libraryVersion,
    resolve(choices) {
      return choices.map((choice) => {
        const entry = bySlug.get(choice.slug);
        if (!entry) throw new Error(`unknown library slug: ${choice.slug}`);
        const maps: AgentFinishLibraryInput['maps'] = {};
        const colour = read(entry.maps.colour), normal = read(entry.maps.normal), mr = read(entry.maps.mr);
        if (colour) maps.colour = colour;
        if (normal) maps.normal = normal;
        if (mr) maps.mr = mr;
        return {
          material: choice.material, row: entry.row, maps,
          ...(choice.scale !== undefined ? { scale: choice.scale } : {}), ...(choice.rotationDeg !== undefined ? { rotationDeg: choice.rotationDeg } : {}),
        };
      });
    },
  };
}

/** `--library <material>=<slug>[@<scale>][:90]` as a choice, or null when it does not read. */
export function parseLibraryChoice(arg: string): LibraryChoice | null {
  const match = /^([\x21-\x3c\x3e-\x7e][\x20-\x3c\x3e-\x7e]{0,63})=([a-z0-9][a-z0-9.-]{0,79})(?:@(\d+(?:\.\d+)?))?(:90)?$/.exec(arg);
  if (!match) return null;
  return { material: match[1]!, slug: match[2]!, ...(match[3] ? { scale: Number(match[3]) } : {}), ...(match[4] ? { rotationDeg: 90 as const } : {}) };
}
