import { ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { type Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { transitionOrder } from './order-state';
import { vendorCanReadCommerce } from './panel-access';
import { normalizeOrderPhotos } from './order-photos';

type ShipmentViewer = { buyerId: string } | { vendorId: string };
const shipmentSelect = {
  orderId: true, trackingNumber: true, shippedAt: true, photos: { select: { id: true }, orderBy: { position: 'asc' } },
} as const satisfies Prisma.CommerceShipmentSelect;
const replaySelect = { ...shipmentSelect, requestKey: true, fingerprint: true } as const;
type SavedShipment = Prisma.CommerceShipmentGetPayload<{ select: typeof replaySelect }>;

@Injectable()
export class CommerceShipmentService {
  constructor(private readonly prisma: PrismaService) {}

  private replay({ requestKey, fingerprint, ...shipment }: SavedShipment, key: string, digest: string) {
    if (requestKey !== key || fingerprint !== digest) throw new ConflictException({ code: 'COMMERCE_SHIPMENT_CONFLICT', message: 'This order already has shipment evidence.' });
    return shipment;
  }

  async ship(orderId: string, vendorId: string, ownerId: string, key: string, input: { trackingNumber: string; revision: number }, files: Express.Multer.File[]) {
    const { trackingNumber, revision } = input;
    const digest = createHash('sha256').update(JSON.stringify([trackingNumber, revision, files.map(({ buffer }) => createHash('sha256').update(buffer).digest('hex'))])).digest('hex');
    const order = await this.prisma.commerceOrder.findFirst({ where: { id: orderId, vendorId }, select: { state: true, stateRevision: true,
      shipment: { select: replaySelect },
    } });
    if (!order) throw new NotFoundException('Order not found.');
    if (order.shipment) return this.replay(order.shipment, key, digest);
    this.assertPaid(order, revision);
    const photos = await normalizeOrderPhotos(files, 'SHIPMENT');

    return this.prisma.$transaction(async (tx) => {
      const [seller] = await tx.$queryRaw<{ slug: string }[]>`
        SELECT v.slug FROM vendor_profiles v JOIN vendor_members m ON m.vendor_id = v.id
        WHERE v.id = ${vendorId} AND v.status = 'APPROVED' AND m.user_id = ${ownerId} AND m.role = 'OWNER' FOR SHARE OF v, m
      `;
      if (!seller || !vendorCanReadCommerce('APPROVED', seller.slug)) throw new ForbiddenException({ code: 'COMMERCE_VENDOR_UNAVAILABLE' });
      const [locked] = await tx.$queryRaw<{ state: string; stateRevision: number }[]>`
        SELECT state, state_revision AS "stateRevision" FROM commerce_orders WHERE id = ${orderId} AND vendor_id = ${vendorId} FOR UPDATE
      `;
      if (!locked) throw new NotFoundException('Order not found.');
      const existing = await tx.commerceShipment.findUnique({ where: { orderId }, select: replaySelect });
      if (existing) return this.replay(existing, key, digest);
      this.assertPaid(locked, revision);
      const shipment = await tx.commerceShipment.create({
        data: { orderId, trackingNumber, requestKey: key, fingerprint: digest,
          photos: { create: photos.map((bytes, position) => ({ bytes: new Uint8Array(bytes), position })) } }, select: shipmentSelect,
      });
      await transitionOrder(tx, orderId, revision, { state: 'SHIPPED', source: 'VENDOR', reason: 'shipment-evidence-recorded' });
      return shipment;
    });
  }

  private assertPaid(order: { state: string; stateRevision: number }, revision: number) {
    if (order.state !== 'PAID_HELD' || order.stateRevision !== revision) {
      throw new ConflictException({ code: 'COMMERCE_ORDER_STATE_CONFLICT', message: 'Refresh the order before recording shipment.' });
    }
  }

  async read(viewer: ShipmentViewer, orderId: string) {
    const shipment = await this.prisma.commerceShipment.findFirst({ where: { orderId, order: viewer }, select: shipmentSelect });
    if (!shipment) throw new NotFoundException('Shipment not found.');
    return shipment;
  }

  async image(viewer: ShipmentViewer, orderId: string, id: string) {
    const photo = await this.prisma.commerceShipmentPhoto.findFirst({ where: { id, orderId, shipment: { order: viewer } }, select: { bytes: true } });
    if (!photo) throw new NotFoundException('Shipment photo not found.');
    return Buffer.from(photo.bytes);
  }
}
