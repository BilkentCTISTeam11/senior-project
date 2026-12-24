import { BadRequestException, Injectable } from '@nestjs/common';
import { CampaignStatus, CampaignType, type HomeModule, HomeModuleStatus, HomeModuleType, type Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { DISPLAY_ONLY_PRODUCT_SELECT, isDisplayOnlyVendorSlug, isPurchasable } from './display-only';
import { newestGroupIds } from './product-families.query';
import { type ProductCard, ProductsService } from './products.service';
import { PUBLIC_PRODUCT_INPUT, PUBLIC_VENDOR_INPUT } from './public-where';

export interface HeroConfig {
  linkUrl?: string;
  linkLabel?: string;
}
export interface VendorsConfig {
  vendorIds: string[];
}
export interface PicksConfig {
  /** Explicit picks; when empty, the products of running Editor's Pick campaigns (V17). */
  productIds?: string[];
}
export interface NewArrivalsConfig {
  days: number;
  limit: number;
}
export interface RoomsConfig {
  rooms: { label: string; query: string }[];
}

export type ModuleState = 'LIVE' | 'SCHEDULED' | 'EXPIRED' | 'DRAFT' | 'ARCHIVED';

export type ResolvedContent =
  | { kind: 'hero'; linkUrl: string | null; linkLabel: string | null }
  | { kind: 'vendors'; vendors: { id: string; slug: string; companyName: string; logoUrl: string | null; city: string | null }[] }
  | { kind: 'products'; products: ProductCard[] }
  | { kind: 'rooms'; rooms: { label: string; query: string }[] };

const PUBLIC_PRODUCT: Prisma.ProductWhereInput = PUBLIC_PRODUCT_INPUT;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const fail = (message: string) => new BadRequestException({ code: 'HOME_CONFIG', message });

/** Checks a module's `config` for its type and returns the cleaned value; anything else answers 400 HOME_CONFIG. */
export function validateConfig(type: HomeModuleType, raw: unknown): Prisma.InputJsonObject {
  const c = (raw ?? {}) as Record<string, unknown>;
  const ids = (value: unknown, max: number, what: string) => {
    if (!Array.isArray(value) || value.length > max || !value.every((v) => typeof v === 'string' && UUID.test(v))) {
      throw fail(`${what} must be a list of at most ${max} ids.`);
    }
    return [...new Set(value as string[])];
  };
  switch (type) {
    case HomeModuleType.HERO: {
      const linkUrl = c.linkUrl === undefined || c.linkUrl === '' ? undefined : c.linkUrl;
      if (linkUrl !== undefined && (typeof linkUrl !== 'string' || !/^\/(?![/\\])[^\s]{0,200}$/.test(linkUrl))) throw fail('linkUrl must be a path inside Renoda, e.g. /search?q=koltuk.');
      const linkLabel = typeof c.linkLabel === 'string' ? c.linkLabel.trim().slice(0, 40) : undefined;
      return { ...(linkUrl ? { linkUrl } : {}), ...(linkLabel ? { linkLabel } : {}) };
    }
    case HomeModuleType.FEATURED_VENDORS: {
      const vendorIds = ids(c.vendorIds, 12, 'vendorIds');
      if (vendorIds.length === 0) throw fail('Pick at least one vendor.');
      return { vendorIds };
    }
    case HomeModuleType.EDITORS_PICK:
      return { productIds: c.productIds === undefined ? [] : ids(c.productIds, 24, 'productIds') };
    case HomeModuleType.NEW_ARRIVALS: {
      const days = Number(c.days ?? 14);
      const limit = Number(c.limit ?? 12);
      if (!Number.isInteger(days) || days < 1 || days > 90) throw fail('days must be 1–90.');
      if (!Number.isInteger(limit) || limit < 4 || limit > 24) throw fail('limit must be 4–24.');
      return { days, limit };
    }
    case HomeModuleType.BY_ROOM: {
      const rooms = c.rooms;
      if (
        !Array.isArray(rooms) ||
        rooms.length === 0 ||
        rooms.length > 8 ||
        !rooms.every((r) => r && typeof r.label === 'string' && typeof r.query === 'string' && r.label.trim() && r.query.trim())
      ) {
        throw fail('rooms must be 1–8 entries with a label and a search query.');
      }
      return { rooms: (rooms as RoomsConfig['rooms']).map((r) => ({ label: r.label.trim().slice(0, 40), query: r.query.trim().slice(0, 80) })) };
    }
  }
}

export function stateOf(m: Pick<HomeModule, 'status' | 'startsAt' | 'endsAt'>, now = new Date()): ModuleState {
  if (m.status === HomeModuleStatus.ARCHIVED) return 'ARCHIVED';
  if (m.status === HomeModuleStatus.DRAFT) return 'DRAFT';
  if (m.endsAt && m.endsAt <= now) return 'EXPIRED';
  if (m.startsAt && m.startsAt > now) return 'SCHEDULED';
  return 'LIVE';
}

/**
 * A13 Vitrin: turns the configured modules into what the Discover page shows. Only public things come out —
 * approved vendors, live products (not taken down) — so a curated id that went offline simply drops out. So does a display
 * product (ABO, docs/legal/abo-display-only.md): the catalogue shows it, the team and the vendors never promote it.
 */
@Injectable()
export class HomeService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly products: ProductsService,
  ) {}

  /** What GET /home serves: ACTIVE modules inside their time window, in order. */
  async live(now = new Date()) {
    const modules = await this.prisma.homeModule.findMany({
      where: {
        status: HomeModuleStatus.ACTIVE,
        AND: [{ OR: [{ startsAt: null }, { startsAt: { lte: now } }] }, { OR: [{ endsAt: null }, { endsAt: { gt: now } }] }],
      },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    });
    return this.resolve(modules, now);
  }

  async resolve(modules: HomeModule[], now = new Date()) {
    return Promise.all(
      modules.map(async (m) => ({
        id: m.id,
        type: m.type,
        title: m.title,
        subtitle: m.subtitle,
        state: stateOf(m, now),
        content: await this.content(m, now),
      })),
    );
  }

  private async content(m: HomeModule, now: Date): Promise<ResolvedContent> {
    const config = m.config as Record<string, unknown>;
    switch (m.type) {
      case HomeModuleType.HERO:
        return { kind: 'hero', linkUrl: (config.linkUrl as string) ?? null, linkLabel: (config.linkLabel as string) ?? null };
      case HomeModuleType.FEATURED_VENDORS: {
        const ids = (config.vendorIds as string[]) ?? [];
        const rows = await this.prisma.vendorProfile.findMany({
          where: { id: { in: ids }, ...PUBLIC_VENDOR_INPUT },
          select: { id: true, slug: true, companyName: true, logoUrl: true, locations: { select: { city: true }, take: 1, orderBy: { createdAt: 'asc' } } },
        });
        const byId = new Map(rows.filter((r) => !isDisplayOnlyVendorSlug(r.slug)).map((r) => [r.id, r]));
        return {
          kind: 'vendors',
          vendors: ids
            .map((id) => byId.get(id))
            .filter((v): v is NonNullable<typeof v> => Boolean(v))
            .map(({ locations, ...v }) => ({ ...v, city: locations[0]?.city ?? null })),
        };
      }
      case HomeModuleType.EDITORS_PICK: {
        let ids = (config.productIds as string[] | undefined) ?? [];
        if (ids.length === 0) {
          const campaigns = await this.prisma.campaign.findMany({
            where: {
              type: CampaignType.EDITORS_PICK,
              status: CampaignStatus.SCHEDULED,
              AND: [{ OR: [{ startsAt: null }, { startsAt: { lte: now } }] }, { OR: [{ endsAt: null }, { endsAt: { gt: now } }] }],
            },
            orderBy: { reviewedAt: 'desc' },
            take: 10,
            select: { products: { select: { productId: true } } },
          });
          ids = [...new Set(campaigns.flatMap((c) => c.products.map((p) => p.productId)))].slice(0, 24);
        }
        return { kind: 'products', products: await this.publicCards(ids) };
      }
      case HomeModuleType.NEW_ARRIVALS: {
        const days = Number(config.days ?? 14);
        const limit = Number(config.limit ?? 12);
        // CV2-05v-2b: one card per family, windowed and ordered by the FAMILY's age (attaching fresh siblings to an old
        // anchor never makes the family new); the card is the default member.
        const ids = await newestGroupIds(this.prisma, { since: new Date(now.getTime() - days * 86_400_000), limit });
        return { kind: 'products', products: await this.products.cardsByIds(ids) };
      }
      case HomeModuleType.BY_ROOM:
        return { kind: 'rooms', rooms: (config.rooms as RoomsConfig['rooms']) ?? [] };
    }
  }

  /** Curated ids in their order, keeping only the ones customers can see and buy. */
  async publicCards(ids: string[]): Promise<ProductCard[]> {
    if (ids.length === 0) return [];
    const visible = await this.prisma.product.findMany({
      where: { id: { in: ids }, ...PUBLIC_PRODUCT },
      select: { id: true, vendor: { select: { slug: true } }, ...DISPLAY_ONLY_PRODUCT_SELECT },
    });
    const ok = new Set(visible.filter(isPurchasable).map((v) => v.id));
    return this.products.cardsByIds(ids.filter((id) => ok.has(id)));
  }
}
