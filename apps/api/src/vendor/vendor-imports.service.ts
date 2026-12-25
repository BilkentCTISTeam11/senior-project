import { slugBase } from '@keyif/catalog-manifest/tr-fold';
import { isObjectProduct } from '../catalog/object-product';
import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import { CONFIG_MODULE_CATEGORY_SLUGS } from '@keyif/scene-schema';
import { AnchorType, ImportStatus, Prisma, ProductStatus } from '../generated/prisma/client';
import { uploadFileName } from '../common/upload-name';
import { isSkuConflict } from './sku';
import { isSlugTaken } from '../catalog/product-identity';
import { PrismaService } from '../prisma/prisma.service';
import { normalizeKey, parseCsv, parseNumber } from './csv';

export const IMPORT_MAX_BYTES = 20 * 1024 * 1024;
export const IMPORT_MAX_ROWS = 5000;

export const IMPORT_FIELDS = [
  'name',
  'sku',
  'price',
  'stock',
  'category',
  'description',
  'brand',
  'widthCm',
  'depthCm',
  'heightCm',
  'minStock',
  'leadTimeDays',
] as const;
export type ImportField = (typeof IMPORT_FIELDS)[number];
/** Always needed to place a row. Dimensions are additionally needed for products that do not exist yet. */
export const REQUIRED_FIELDS: ImportField[] = ['name', 'sku', 'price', 'stock', 'category'];
export const NEW_PRODUCT_FIELDS: ImportField[] = ['widthCm', 'depthCm', 'heightCm'];

export type ImportMapping = Partial<Record<ImportField, string>>;
export type RowLevel = 'OK' | 'WARNING' | 'ERROR';
export type RowAction = 'CREATE' | 'UPDATE_PRODUCT' | 'UPDATE_VARIANT';

export interface RowIssue {
  code: string;
  field?: ImportField;
}

export interface PlannedRow {
  /** 1-based line number in the file, header included. */
  line: number;
  sku: string | null;
  name: string | null;
  action: RowAction | null;
  level: RowLevel;
  issues: RowIssue[];
  apply?: {
    productId?: string;
    variantId?: string;
    previousStock?: number | null;
    product?: {
      name?: string;
      price?: number;
      categoryId?: string;
      description?: string;
      brand?: string;
      widthM?: number;
      depthM?: number;
      heightM?: number;
    };
    stock?: number | null;
    minStock?: number | null;
    leadTimeDays?: number | null;
  };
}

const ALIASES: Record<ImportField, string[]> = {
  name: ['urunadi', 'ad', 'name', 'title', 'baslik', 'urun'],
  sku: ['urunkodusku', 'sku', 'stokkodu', 'urunkodu', 'kod'],
  price: ['fiyat', 'price', 'satisfiyati'],
  stock: ['stok', 'stock', 'adet', 'stokadedi'],
  category: ['kategori', 'category'],
  description: ['aciklama', 'description', 'tanim'],
  brand: ['marka', 'brand', 'koleksiyon', 'markakoleksiyon'],
  widthCm: ['genislik', 'genislikcm', 'width', 'widthcm'],
  depthCm: ['derinlik', 'derinlikcm', 'depth', 'depthcm'],
  heightCm: ['yukseklik', 'yukseklikcm', 'height', 'heightcm'],
  minStock: ['minimumstok', 'minstok', 'minstock', 'minimumstock'],
  leadTimeDays: ['hazirliksuresi', 'hazirliksuresigun', 'leadtime', 'leadtimedays'],
};

/** Header → field guess, matched on the normalised header text. */
export function suggestMapping(headers: string[]): ImportMapping {
  const mapping: ImportMapping = {};
  const used = new Set<string>();
  for (const field of IMPORT_FIELDS) {
    const hit = headers.find((h) => !used.has(h) && ALIASES[field].includes(normalizeKey(h)));
    if (hit) {
      mapping[field] = hit;
      used.add(hit);
    }
  }
  return mapping;
}

const TEMPLATE = [
  'Ürün adı;Ürün kodu (SKU);Fiyat;Stok;Kategori;Açıklama;Marka;Genişlik (cm);Derinlik (cm);Yükseklik (cm)',
  'Luna Modüler Koltuk;KYF-LUNA-01;42.900;12;Koltuk;Modüler yapılı koltuk;Renoda Studio;280;96;78',
  'Kora Yan Sehpa;KYF-KORA-02;7.850;30;Sehpa;Yuvarlak yan sehpa;Renoda Studio;45;45;50',
].join('\r\n');
export const importTemplate = (): string => `\uFEFF${TEMPLATE}\r\n`;

const LARGE_PRICE_CHANGE = 0.5;

/** CV2-17: the shared Turkish fold, at most 80 characters. */
function slugify(input: string): string {
  return slugBase(input, 80) || 'urun';
}

/** V20 Toplu Ürün Aktarımı [FR-VND-08]: staged CSV import — upload, map columns, validate, apply. */
@Injectable()
export class VendorImportsService {
  constructor(private readonly prisma: PrismaService) {}

  list(vendorId: string) {
    return this.prisma.vendorImport.findMany({
      where: { vendorId },
      orderBy: { createdAt: 'desc' },
      take: 20,
      select: {
        id: true,
        filename: true,
        status: true,
        totalRows: true,
        okRows: true,
        warningRows: true,
        errorRows: true,
        createdAt: true,
        completedAt: true,
      },
    });
  }

  async upload(vendorId: string, userId: string, file: { originalname: string; buffer: Buffer; size: number }) {
    if (file.size > IMPORT_MAX_BYTES) {
      throw new BadRequestException({ code: 'IMPORT_TOO_LARGE', message: 'The file is larger than 20 MB.' });
    }
    let parsed;
    try {
      parsed = parseCsv(file.buffer.toString('utf8'));
    } catch {
      throw new BadRequestException({ code: 'IMPORT_MALFORMED', message: 'The file is not a valid CSV (an unclosed quote).' });
    }
    if (parsed.headers.length === 0 || parsed.headers.every((h) => h === '')) {
      throw new BadRequestException({ code: 'IMPORT_EMPTY', message: 'The file has no header row.' });
    }
    if (parsed.rows.length === 0) {
      throw new BadRequestException({ code: 'IMPORT_EMPTY', message: 'The file has no data rows.' });
    }
    if (parsed.rows.length > IMPORT_MAX_ROWS) {
      throw new BadRequestException({ code: 'IMPORT_TOO_MANY_ROWS', message: `The file has more than ${IMPORT_MAX_ROWS} rows.` });
    }
    const row = await this.prisma.vendorImport.create({
      data: {
        vendorId,
        userId,
        filename: uploadFileName(file.originalname).slice(0, 200),
        headers: parsed.headers,
        rawCsv: file.buffer.toString('utf8'),
        totalRows: parsed.rows.length,
      },
    });
    return {
      id: row.id,
      filename: row.filename,
      headers: parsed.headers,
      totalRows: parsed.rows.length,
      suggestedMapping: suggestMapping(parsed.headers),
      sample: parsed.rows.slice(0, 5),
    };
  }

  /** Dry run: builds the plan for the given mapping and stores the counts and a capped report. */
  async validate(vendorId: string, row: { id: string }, mapping: ImportMapping) {
    const record = await this.prisma.vendorImport.findUniqueOrThrow({ where: { id: row.id } });
    if (record.status === ImportStatus.COMPLETED) {
      throw new ConflictException({ code: 'IMPORT_DONE', message: 'This import was already applied.' });
    }
    const headers = record.headers as string[];
    this.assertMapping(mapping, headers);
    const plan = await this.plan(vendorId, record.rawCsv, headers, mapping);
    const counts = this.count(plan);
    await this.prisma.vendorImport.update({
      where: { id: record.id },
      data: {
        status: ImportStatus.VALIDATED,
        mapping: mapping as Prisma.InputJsonValue,
        okRows: counts.ok,
        warningRows: counts.warning,
        errorRows: counts.error,
        report: plan.filter((r) => r.level !== 'OK').slice(0, 500).map(({ apply: _apply, ...r }) => r) as unknown as Prisma.InputJsonValue,
      },
    });
    return {
      id: record.id,
      counts,
      creates: plan.filter((r) => r.action === 'CREATE' && r.level !== 'ERROR').length,
      updates: plan.filter((r) => r.action && r.action !== 'CREATE' && r.level !== 'ERROR').length,
      problems: plan.filter((r) => r.level !== 'OK').slice(0, 200).map(({ apply: _apply, ...r }) => r),
      preview: plan.slice(0, 20).map(({ apply: _apply, ...r }) => r),
    };
  }

  /** Applies every OK and WARNING row of the validated plan; ERROR rows are skipped and reported. */
  async commit(vendorId: string, row: { id: string }) {
    const record = await this.prisma.vendorImport.findUniqueOrThrow({ where: { id: row.id } });
    if (record.status === ImportStatus.COMPLETED) {
      throw new ConflictException({ code: 'IMPORT_DONE', message: 'This import was already applied.' });
    }
    if (record.status === ImportStatus.IMPORTING) {
      throw new ConflictException({ code: 'IMPORT_IN_PROGRESS', message: 'This import is already being applied.' });
    }
    if (record.status !== ImportStatus.VALIDATED || !record.mapping) {
      throw new ConflictException({ code: 'IMPORT_NOT_VALIDATED', message: 'Validate the file before importing.' });
    }
    // Claim the import atomically: of two simultaneous commits (double click, two tabs) only one gets past here.
    const claimed = await this.prisma.vendorImport.updateMany({
      where: { id: record.id, status: ImportStatus.VALIDATED },
      data: { status: ImportStatus.IMPORTING },
    });
    if (claimed.count !== 1) {
      throw new ConflictException({ code: 'IMPORT_IN_PROGRESS', message: 'This import is already being applied.' });
    }
    try {
      return await this.apply(vendorId, record);
    } catch (error) {
      // Give the import back so it can be retried; rows that were already written are simply updated next time.
      await this.prisma.vendorImport.updateMany({ where: { id: record.id, status: ImportStatus.IMPORTING }, data: { status: ImportStatus.VALIDATED } });
      if (isSkuConflict(error)) {
        throw new ConflictException({ code: 'SKU_TAKEN', message: 'A stock code in the file was taken by another product while importing. Validate again.' });
      }
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
        throw new ConflictException({ code: 'IMPORT_STALE', message: 'A listing in the file changed while importing. Validate again.' });
      }
      throw error;
    }
  }

  private async apply(vendorId: string, record: Prisma.VendorImportGetPayload<object>) {
    const headers = record.headers as string[];
    // The plan is rebuilt: the catalogue may have changed since validation.
    const plan = await this.plan(vendorId, record.rawCsv, headers, record.mapping as ImportMapping);
    const applicable = plan.filter((r) => r.level !== 'ERROR' && r.apply);
    if (applicable.length === 0) {
      throw new BadRequestException({ code: 'IMPORT_NOTHING', message: 'There is no valid row to import.' });
    }

    const slugs = new Set<string>();
    for (let i = 0; i < applicable.length; i += 100) {
      const batch = applicable.slice(i, i + 100);
      const ops: Prisma.PrismaPromise<unknown>[] = [];
      // GENEL-25: the listings whose price changes are locked first, so each write below sees the variants as they are then.
      const priced = batch.flatMap((r) => (r.action === 'UPDATE_PRODUCT' && r.apply!.product!.price !== undefined ? [r.apply!.productId!] : []));
      if (priced.length > 0) ops.push(this.prisma.$queryRaw`SELECT id FROM products WHERE id = ANY(${priced}) ORDER BY id FOR UPDATE`);
      for (const r of batch) ops.push(...(await this.operations(vendorId, r, slugs)));
      await this.prisma.$transaction(ops);
    }

    const counts = this.count(plan);
    await this.prisma.vendorImport.update({
      where: { id: record.id },
      data: {
        status: ImportStatus.COMPLETED,
        completedAt: new Date(),
        okRows: counts.ok,
        warningRows: counts.warning,
        errorRows: counts.error,
        report: plan.filter((r) => r.level !== 'OK').slice(0, 500).map(({ apply: _apply, ...r }) => r) as unknown as Prisma.InputJsonValue,
        rawCsv: '', // the staged file is not kept once applied
      },
    });
    return { id: record.id, counts, applied: applicable.length };
  }

  // ───────────────────────── planning ─────────────────────────

  private assertMapping(mapping: ImportMapping, headers: string[]): void {
    for (const [field, header] of Object.entries(mapping)) {
      if (!(IMPORT_FIELDS as readonly string[]).includes(field)) {
        throw new BadRequestException({ code: 'IMPORT_MAPPING', message: `Unknown field ${field}.` });
      }
      if (header && !headers.includes(header)) {
        throw new BadRequestException({ code: 'IMPORT_MAPPING', message: `Column "${header}" is not in the file.` });
      }
    }
    const missing = REQUIRED_FIELDS.filter((f) => !mapping[f]);
    if (missing.length > 0) {
      throw new BadRequestException({
        code: 'IMPORT_MAPPING_INCOMPLETE',
        message: 'Map every required column.',
        details: missing,
      });
    }
  }

  private count(plan: PlannedRow[]) {
    return {
      total: plan.length,
      ok: plan.filter((r) => r.level === 'OK').length,
      warning: plan.filter((r) => r.level === 'WARNING').length,
      error: plan.filter((r) => r.level === 'ERROR').length,
    };
  }

  private async plan(vendorId: string, csv: string, headers: string[], mapping: ImportMapping): Promise<PlannedRow[]> {
    const parsed = parseCsv(csv);
    const column = (field: ImportField): number => {
      const header = mapping[field];
      return header ? headers.indexOf(header) : -1;
    };
    const idx = Object.fromEntries(IMPORT_FIELDS.map((f) => [f, column(f)])) as Record<ImportField, number>;

    const [products, variants, categories] = await Promise.all([
      this.prisma.product.findMany({
        where: { vendorId, deletedAt: null, sku: { not: null } },
        // The cheapest variant bounds the price a row may set (GENEL-25).
        select: { id: true, sku: true, price: true, kind: true, variants: { orderBy: { priceDelta: 'asc' }, take: 1, select: { priceDelta: true } } },
      }),
      this.prisma.productVariant.findMany({
        where: { product: { vendorId, deletedAt: null }, sku: { not: null } },
        select: { id: true, sku: true, stock: true, productId: true, product: { select: { kind: true } } },
      }),
      // CV3-01b §3.4: the configurable-module leaves (kitchen and storage) are not importable (CATEGORY_UNKNOWN; a DB trigger enforces it too).
      this.prisma.category.findMany({
        where: { children: { none: {} }, slug: { notIn: Object.values(CONFIG_MODULE_CATEGORY_SLUGS) } },
        select: { id: true, name: true, slug: true },
      }),
    ]);
    const productBySku = new Map(products.map((p) => [p.sku!.toLocaleLowerCase('tr'), p]));
    const variantBySku = new Map(variants.map((v) => [v.sku!.toLocaleLowerCase('tr'), v]));
    const categoryByKey = new Map<string, string[]>();
    for (const c of categories) {
      for (const key of new Set([normalizeKey(c.name), normalizeKey(c.slug)])) {
        categoryByKey.set(key, [...(categoryByKey.get(key) ?? []), c.id]);
      }
    }

    const seen = new Set<string>();
    return parsed.rows.map((cells, n): PlannedRow => {
      const cell = (field: ImportField): string => (idx[field] >= 0 ? (cells[idx[field]] ?? '').trim() : '');
      const issues: RowIssue[] = [];
      const error = (code: string, field?: ImportField) => issues.push({ code: `E_${code}`, field });
      const warn = (code: string, field?: ImportField) => issues.push({ code: `W_${code}`, field });
      const line = n + 2;
      const sku = cell('sku');
      const name = cell('name');
      const result = (
        action: RowAction | null,
        apply?: PlannedRow['apply'],
      ): PlannedRow => ({
        line,
        sku: sku || null,
        name: name || null,
        action,
        level: issues.some((i) => i.code.startsWith('E_')) ? 'ERROR' : issues.length > 0 ? 'WARNING' : 'OK',
        issues,
        apply,
      });

      if (!sku) {
        error('SKU_REQUIRED', 'sku');
        return result(null);
      }
      const key = sku.toLocaleLowerCase('tr');
      if (seen.has(key)) {
        error('SKU_DUPLICATE', 'sku');
        return result(null);
      }
      seen.add(key);

      const stockText = cell('stock');
      let stock: number | null | undefined;
      if (stockText !== '') {
        const value = parseNumber(stockText);
        if (!Number.isInteger(value) || value < 0 || value > 1_000_000) error('STOCK_INVALID', 'stock');
        else stock = value;
      } else stock = null;

      const optionalInt = (field: 'minStock' | 'leadTimeDays', max: number): number | null | undefined => {
        const text = cell(field);
        if (text === '') return undefined;
        const value = parseNumber(text);
        if (!Number.isInteger(value) || value < 0 || value > max) {
          error(field === 'minStock' ? 'MIN_STOCK_INVALID' : 'LEAD_TIME_INVALID', field);
          return undefined;
        }
        return value;
      };
      const minStock = optionalInt('minStock', 1_000_000);
      const leadTimeDays = optionalInt('leadTimeDays', 365);

      // A row whose SKU is a variant code only updates that variant's stock figures.
      const variant = variantBySku.get(key);
      const existing = productBySku.get(key);
      // Match across all commercial kinds. Product SKU keeps precedence over variant SKU;
      // an unsupported resolved target is an error, never a filtered-away CREATE candidate.
      if ((existing || variant) && !isObjectProduct(existing ?? variant?.product)) {
        error('PRODUCT_KIND_UNSUPPORTED', 'sku');
        return result(null);
      }
      if (variant && !existing) {
        if (stock === undefined) return result(null);
        if (name || cell('price') || cell('category')) warn('VARIANT_STOCK_ONLY');
        return result('UPDATE_VARIANT', {
          variantId: variant.id,
          previousStock: variant.stock,
          stock,
          minStock,
          leadTimeDays,
        });
      }

      const product: NonNullable<PlannedRow['apply']>['product'] = {};

      const priceText = cell('price');
      if (priceText !== '') {
        const price = parseNumber(priceText);
        if (Number.isNaN(price) || price < 0 || price > 10_000_000) error('PRICE_INVALID', 'price');
        else if (existing?.variants.some((v) => Number(v.priceDelta) < -price)) error('PRICE_BELOW_VARIANT', 'price');
        else {
          product.price = price;
          if (existing && Number(existing.price) > 0 && Math.abs(price - Number(existing.price)) / Number(existing.price) > LARGE_PRICE_CHANGE) {
            warn('PRICE_CHANGE_LARGE', 'price');
          }
        }
      } else if (!existing) error('PRICE_REQUIRED', 'price');

      if (name) {
        if (name.length < 2 || name.length > 140) error('NAME_INVALID', 'name');
        else product.name = name;
      } else if (!existing) error('NAME_REQUIRED', 'name');

      const categoryText = cell('category');
      if (categoryText !== '') {
        const last = categoryText.split(/[/>]/).pop()!.trim();
        const matches = categoryByKey.get(normalizeKey(last)) ?? [];
        if (matches.length === 1) product.categoryId = matches[0];
        else error(matches.length > 1 ? 'CATEGORY_AMBIGUOUS' : 'CATEGORY_UNKNOWN', 'category');
      } else if (!existing) error('CATEGORY_REQUIRED', 'category');

      const description = cell('description');
      if (description) {
        if (description.length > 4000) error('DESCRIPTION_TOO_LONG', 'description');
        else product.description = description;
      }
      const brand = cell('brand');
      if (brand) {
        if (brand.length > 120) error('BRAND_TOO_LONG', 'brand');
        else product.brand = brand;
      }

      const dim = (field: 'widthCm' | 'depthCm' | 'heightCm'): number | undefined => {
        const text = cell(field);
        if (text === '') {
          if (!existing) error('DIMENSIONS_REQUIRED', field);
          return undefined;
        }
        const cm = parseNumber(text);
        if (Number.isNaN(cm) || cm < 1 || cm > 2000) {
          error('DIMENSION_INVALID', field);
          return undefined;
        }
        return cm / 100; // the catalogue stores metres (CON-07)
      };
      product.widthM = dim('widthCm');
      product.depthM = dim('depthCm');
      product.heightM = dim('heightCm');

      return result(existing ? 'UPDATE_PRODUCT' : 'CREATE', {
        productId: existing?.id,
        product,
        stock,
        minStock,
        leadTimeDays,
      });
    });
  }

  // ───────────────────────── applying ─────────────────────────

  private async operations(vendorId: string, r: PlannedRow, slugs: Set<string>): Promise<Prisma.PrismaPromise<unknown>[]> {
    const a = r.apply!;
    const stockData = {
      ...(a.stock !== undefined ? { stock: a.stock } : {}),
      ...(a.minStock !== undefined ? { minStock: a.minStock } : {}),
      ...(a.leadTimeDays !== undefined ? { leadTimeDays: a.leadTimeDays } : {}),
    };

    if (r.action === 'UPDATE_VARIANT') {
      let available: boolean | undefined;
      if (a.stock === 0) available = false;
      else if (a.previousStock === 0 && a.stock !== null && a.stock !== undefined) available = true;
      return [
        this.prisma.productVariant.update({
          where: { id: a.variantId! },
          data: { ...stockData, ...(available !== undefined ? { available } : {}) },
        }),
      ];
    }

    const p = a.product!;
    const fields = {
      ...(p.name ? { name: p.name } : {}),
      ...(p.price !== undefined ? { price: p.price } : {}),
      ...(p.categoryId ? { categoryId: p.categoryId } : {}),
      ...(p.description !== undefined ? { description: p.description } : {}),
      ...(p.brand !== undefined ? { brand: p.brand } : {}),
      ...(p.widthM !== undefined ? { width: p.widthM } : {}),
      ...(p.depthM !== undefined ? { depth: p.depthM } : {}),
      ...(p.heightM !== undefined ? { height: p.heightM } : {}),
      ...stockData,
    };
    if (r.action === 'UPDATE_PRODUCT') {
      // GENEL-25: a variant made cheaper after the plan was built matches no row here (P2025, see `commit`).
      const where = { id: a.productId!, ...(p.price !== undefined ? { variants: { none: { priceDelta: { lt: -p.price } } } } : {}) };
      return [this.prisma.product.update({ where, data: fields })];
    }
    return [
      this.prisma.product.create({
        data: {
          vendorId,
          name: p.name!,
          slug: await this.uniqueSlug(p.name!, slugs),
          sku: r.sku,
          price: p.price!,
          categoryId: p.categoryId!,
          description: p.description ?? '',
          brand: p.brand ?? null,
          width: p.widthM!,
          depth: p.depthM!,
          height: p.heightM!,
          anchorType: AnchorType.FLOOR,
          status: ProductStatus.DRAFT, // imports never publish; the vendor reviews and activates
          ...stockData,
        },
      }),
    ];
  }

  private async uniqueSlug(name: string, taken: Set<string>): Promise<string> {
    const base = slugify(name);
    for (let i = 0; i < 100; i++) {
      const candidate = i === 0 ? base : `${base}-${i + 1}`;
      if (taken.has(candidate)) continue;
      // CV2-17: a former slug (`product_slug_redirects`) is taken too.
      if (!(await isSlugTaken(this.prisma, candidate))) {
        taken.add(candidate);
        return candidate;
      }
    }
    const fallback = `${base}-${Date.now().toString(36)}`;
    taken.add(fallback);
    return fallback;
  }
}
