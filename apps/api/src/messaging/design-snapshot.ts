import { RoomDocumentSchema, type SceneDocument } from '@keyif/scene-schema';
import { effectiveRoom, summarizeCost, type CostLine, type PricedProduct, type VendorSubtotal } from '@keyif/scene-engine';

/** FR-MSG-04: what a message stores in `attachedSummary` (prices at send time; later changes do not alter it). */
export interface DesignSnapshot {
  designName: string;
  roomName: string;
  version: number;
  capturedAt: string;
  currency: string;
  total: number;
  vendors: VendorSubtotal[];
  lines: Omit<CostLine, 'itemId'>[];
  surfaceLines?: ReturnType<typeof summarizeCost>['surfaceLines'];
  otherVendorCount: number;
}

export interface DesignSnapshotInput {
  design: { name: string; version: number };
  roomName: string;
  /** The parsed design scene. */
  scene: SceneDocument;
  /** The room's stored document (parsed here, as the service always did). */
  room: unknown;
  /** The scene catalogue's priced products (`DesignsService.catalogFor(scene).priced`, built by `pricedProductOf`). */
  priced: ReadonlyMap<string, PricedProduct>;
  recipientVendorId: string;
  capturedAt: Date;
}

/**
 * S4-01 (amendment 8): the snapshot body of `MessagingService.designAttachment`, pure, so the panel demo script stores
 * exactly what a real send stores. Only the recipient vendor's lines and subtotal are kept.
 */
export function buildDesignSnapshot(input: DesignSnapshotInput): DesignSnapshot {
  const { design, roomName, scene, priced, recipientVendorId } = input;
  const cost = summarizeCost(scene, priced, effectiveRoom(RoomDocumentSchema.parse(input.room), scene));
  const vendors = cost.vendors.filter((v) => v.vendorId === recipientVendorId);
  const lines = cost.lines.filter((l) => l.vendorId === recipientVendorId);
  return {
    designName: design.name,
    roomName,
    version: design.version,
    capturedAt: input.capturedAt.toISOString(),
    surfaceLines: cost.surfaceLines.filter((line) => line.vendorId === recipientVendorId),
    currency: (lines[0] ? priced.get(lines[0].productId)?.currency : undefined) ?? cost.currency,
    total: vendors[0]?.subtotal ?? 0,
    otherVendorCount: cost.vendors.length - vendors.length,
    vendors,
    lines: lines.map((l) => ({
      productId: l.productId,
      name: l.name,
      variantName: l.variantName,
      unitPrice: l.unitPrice,
      vendorId: l.vendorId,
    })),
  };
}
