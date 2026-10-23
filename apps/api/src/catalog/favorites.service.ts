import { isObjectProduct } from './object-product';
import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { ProductsService, type ProductCard } from './products.service';

@Injectable()
export class FavoritesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly products: ProductsService,
  ) {}

  async ids(userId: string): Promise<string[]> {
    const rows = await this.prisma.favorite.findMany({ where: { userId, product: { kind: 'OBJECT' } }, select: { productId: true, product: { select: { kind: true } } } });
    return rows.filter((r) => isObjectProduct(r.product)).map((r) => r.productId);
  }

  /** Most recently saved first; reuses the catalog card hydration so listings stay consistent. */
  async list(userId: string): Promise<ProductCard[]> {
    const rows = await this.prisma.favorite.findMany({
      where: { userId, product: { kind: 'OBJECT' } },
      orderBy: { createdAt: 'desc' },
      select: { productId: true, product: { select: { kind: true } } },
    });
    const ids = rows.filter((r) => isObjectProduct(r.product)).map((r) => r.productId);
    return ids.length ? this.products.cardsByIds(ids) : [];
  }

  async add(userId: string, productId: string): Promise<{ favorited: true }> {
    const product = await this.prisma.product.findFirst({
      where: { kind: 'OBJECT', id: productId, status: 'ACTIVE', deletedAt: null, vendor: { status: 'APPROVED' } },
      select: { id: true, kind: true },
    });
    if (!isObjectProduct(product)) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Product not found.' });
    await this.prisma.favorite.upsert({
      where: { userId_productId: { userId, productId } },
      create: { userId, productId },
      update: {},
    });
    return { favorited: true };
  }

  async remove(userId: string, productId: string): Promise<void> {
    await this.prisma.favorite.deleteMany({ where: { userId, productId } });
  }
}
