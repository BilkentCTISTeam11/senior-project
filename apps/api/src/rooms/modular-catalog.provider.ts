import { Injectable, Logger } from '@nestjs/common';
import { type SceneDocument } from '@keyif/scene-schema';
import { modularCatalogOf, type ModularCatalog, type ModularCatalogSource } from '@keyif/scene-engine';
import { PUBLIC_PRODUCT_INPUT } from '../catalog/public-where';
import { PrismaService } from '../prisma/prisma.service';

/** Ids are TEXT columns; a composition's `systemId` is a uuid by schema, re-checked before it reaches a query. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * MOD-1a §5: where the API reads modular systems. `forScene` loads only the pinned `(systemId, rev)` pairs of the stored
 * and submitted scenes (plus each system's current revision), whatever the system status, so an unchanged composition on
 * a HIDDEN system still lays out. `productFilter` is the filter `catalogFor` takes (a share passes its published ids): the
 * mapping is narrowed to products that reader may see. An abstract class so it is its own Nest injection token.
 */
export abstract class ModularCatalogProvider {
  abstract forScene(scene: SceneDocument, stored?: SceneDocument, productFilter?: ReadonlySet<string>): Promise<ModularCatalog>;
}

/**
 * MOD-1a binding (kept for tests): no modular system exists, so the catalogue is always empty (never absent): a composition then gets
 * `COMPOSITION_SYSTEM_UNKNOWN` (BLOCK when new or changed, WARNING when unchanged), never a silent pass. MOD-1b replaces
 * the binding with the DB-backed provider.
 */
@Injectable()
export class EmptyModularCatalogProvider extends ModularCatalogProvider {
  forScene(): Promise<ModularCatalog> {
    return Promise.resolve(new Map());
  }
}

/** The `(systemId, rev)` pairs a scene pins. */
const pinsOf = (scene: SceneDocument | undefined): { systemId: string; rev: number }[] =>
  (scene?.compositions ?? []).map((c) => ({ systemId: c.systemId, rev: c.systemRev }));

/**
 * MOD-1b §6: the DB-backed catalogue in three queries (systems, revisions, mapping), built by the engine's
 * `modularCatalogOf`.
 * - **Systems:** the ones the stored and submitted scenes pin. Security (§6.1): a system that is not ACTIVE is loaded only
 *   when the **stored** scene already pins it; otherwise it is left out, so a guessed DRAFT or HIDDEN id reads exactly like a
 *   random uuid (`COMPOSITION_SYSTEM_UNKNOWN`, no status, revision, key or mapping detail). Such a system is reported at
 *   its `publishedRev`, never at a revision appended since it was last ACTIVE.
 * - **Revisions:** for an ACTIVE system the pinned ones plus its current revision (`REVISION_STALE`); for a stored-pinned
 *   non-ACTIVE system only the stored pins up to `publishedRev` (MOD-1a §5: an unchanged composition on a HIDDEN system
 *   still lays out).
 * - **Mapping:** the rows of the loaded systems whose product passes the public visibility predicate `catalogFor` uses
 *   (no vendor-owner exception), narrowed to `productFilter` when given (a share passes its published ids).
 */
@Injectable()
export class DbModularCatalogProvider extends ModularCatalogProvider {
  private readonly logger = new Logger(DbModularCatalogProvider.name);

  constructor(private readonly prisma: PrismaService) {
    super();
  }

  async forScene(scene: SceneDocument, stored?: SceneDocument, productFilter?: ReadonlySet<string>): Promise<ModularCatalog> {
    const storedPins = pinsOf(stored).filter((p) => UUID.test(p.systemId));
    const storedSystems = new Set(storedPins.map((p) => p.systemId));
    const pins = [...pinsOf(scene).filter((p) => UUID.test(p.systemId)), ...storedPins];
    const ids = [...new Set(pins.map((p) => p.systemId))];
    if (!ids.length) return new Map();
    const rows = await this.prisma.modularSystem.findMany({
      where: { id: { in: ids }, currentRev: { not: null } },
      select: { id: true, status: true, kind: true, vendorId: true, currentRev: true, publishedRev: true },
    });
    // §6.1 / review LOW-1: an ACTIVE system is public (its current revision is published). Any other system is loaded only
    // when the stored scene pins it, and then only as far as it was ever published: its reported current revision is
    // `publishedRev` (never an unpublished one) and only the stored pins up to it are loaded.
    const systems = rows.flatMap((s): ModularCatalogSource['systems'][number][] => {
      if (s.status === 'ACTIVE') return [{ id: s.id, status: s.status, kind: s.kind, vendorId: s.vendorId, currentRev: s.currentRev! }];
      if (!storedSystems.has(s.id) || s.publishedRev === null) return [];
      return [{ id: s.id, status: s.status, kind: s.kind, vendorId: s.vendorId, currentRev: s.publishedRev }];
    });
    if (!systems.length) return new Map();
    const publishedOf = new Map(rows.map((r) => [r.id, r.publishedRev]));
    const loaded = new Map(systems.map((s) => [s.id, s]));
    const wanted = new Map<string, { systemId: string; rev: number }>();
    const add = (p: { systemId: string; rev: number }) => wanted.set(`${p.systemId}:${p.rev}`, p);
    for (const s of systems)
      if (s.status === 'ACTIVE') {
        add({ systemId: s.id, rev: s.currentRev });
        // Defence in depth: an ACTIVE system serves pinned revisions only up to what it ever published.
        const published = publishedOf.get(s.id) ?? s.currentRev;
        for (const p of pins) if (p.systemId === s.id && p.rev <= published) add(p);
      } else for (const p of storedPins) if (p.systemId === s.id && p.rev <= s.currentRev) add(p);
    const [revisions, mapping] = await Promise.all([
      this.prisma.modularSystemRev.findMany({
        where: { OR: [...wanted.values()].map(({ systemId, rev }) => ({ systemId, rev })) },
        select: { systemId: true, rev: true, payload: true },
      }),
      this.prisma.modularSystemProduct.findMany({
        where: {
          systemId: { in: [...loaded.keys()] },
          product: PUBLIC_PRODUCT_INPUT,
          ...(productFilter ? { productId: { in: [...productFilter] } } : {}),
        },
        select: { systemId: true, moduleKey: true, finishKey: true, productId: true, variantId: true },
      }),
    ]);
    return modularCatalogOf({ systems, revisions, mapping }, (dropped) =>
      this.logger.warn(`modular revision ${dropped.systemId}:${dropped.rev} does not parse (${dropped.reason}); left out`),
    );
  }
}
