import { Injectable } from '@nestjs/common';
import { type SceneDocument } from '@keyif/scene-schema';
import { type ModularCatalog } from '@keyif/scene-engine';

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
 * MOD-1a binding: no modular system exists yet, so the catalogue is always empty (never absent): a composition then gets
 * `COMPOSITION_SYSTEM_UNKNOWN` (BLOCK when new or changed, WARNING when unchanged), never a silent pass. MOD-1b replaces
 * the binding with the DB-backed provider.
 */
@Injectable()
export class EmptyModularCatalogProvider extends ModularCatalogProvider {
  forScene(): Promise<ModularCatalog> {
    return Promise.resolve(new Map());
  }
}
