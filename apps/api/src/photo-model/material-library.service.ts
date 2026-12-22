/**
 * OC-30 step 2: the material library as a DETAILED round reads it. The pool (one release's visible, reviewed, AI-pickable rows,
 * the newest revision of each slug) for the pick, and one row's runtime maps for the finish, sha256-checked and kept in memory.
 * Read-only. Only rounds with material selection ask it, so an API without the table serves every other version.
 */
import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import type { AgentFinishLibraryInput, LibraryMaterialRow } from './library-material';
import type { LibraryMapRef } from './library-store';

/** Maps kept in memory (a material is about 0.6 MB): the starter pool fits. */
const MAPS_KEPT_MAX_BYTES = 32 * 1_048_576;

type StoredRow = {
  slug: string; revision: number; libraryVersion: string; source: string; sourceAssetId: string | null; class: string; family: string; tintMode: string;
  repeatWidthMm: number; repeatHeightMm: number; grainAngleDeg: number | null; contrast: number | null; params: unknown; maps: unknown;
};

export const libraryRowOf = (row: Omit<StoredRow, 'maps'>): LibraryMaterialRow => ({
  slug: row.slug, revision: row.revision, libraryVersion: row.libraryVersion, source: row.source as LibraryMaterialRow['source'], sourceAssetId: row.sourceAssetId,
  class: row.class as LibraryMaterialRow['class'], family: row.family, tintMode: row.tintMode as LibraryMaterialRow['tintMode'],
  repeatWidthMm: row.repeatWidthMm, repeatHeightMm: row.repeatHeightMm, grainAngleDeg: row.grainAngleDeg, contrast: row.contrast, params: row.params as LibraryMaterialRow['params'],
});

@Injectable()
export class MaterialLibraryService {
  private readonly kept = new Map<string, Buffer>();
  private keptBytes = 0;

  constructor(private readonly prisma: PrismaService, private readonly storage: StorageService) {}

  /** What code may pick from in this release (owner D4: only rows an admin reviewed). */
  async pool(libraryVersion: string): Promise<LibraryMaterialRow[]> {
    const rows = await this.prisma.libraryMaterial.findMany({ where: { libraryVersion, level: 'REVIEWED', aiPickable: true, visible: true }, orderBy: [{ slug: 'asc' }, { revision: 'desc' }] });
    return rows.filter((row, i) => i === 0 || rows[i - 1]!.slug !== row.slug).map(libraryRowOf);
  }

  /** A picked row and its maps, whatever became of its flags since (a version keeps its material); null when there is no such row. */
  async material(slug: string, revision: number): Promise<Pick<AgentFinishLibraryInput, 'row' | 'maps'> | null> {
    const row = await this.prisma.libraryMaterial.findUnique({ where: { slug_revision: { slug, revision } } });
    if (!row) return null;
    const refs = row.maps as { colour?: LibraryMapRef; normal?: LibraryMapRef; mr?: LibraryMapRef };
    const maps: AgentFinishLibraryInput['maps'] = {};
    for (const kind of ['colour', 'normal', 'mr'] as const) {
      const ref = refs[kind];
      if (ref) maps[kind] = await this.map(ref.key);
    }
    return { row: libraryRowOf(row), maps };
  }

  private async map(key: string): Promise<Buffer> {
    const known = this.kept.get(key);
    if (known) return known;
    const bytes = await this.storage.getLibraryMap(key);
    // The oldest go first; keys are content addresses, so a kept map is never stale.
    for (const [old, held] of this.kept) {
      if (this.keptBytes + bytes.byteLength <= MAPS_KEPT_MAX_BYTES) break;
      this.kept.delete(old);
      this.keptBytes -= held.byteLength;
    }
    if (!this.kept.has(key)) { this.kept.set(key, bytes); this.keptBytes += bytes.byteLength; }
    return bytes;
  }
}
