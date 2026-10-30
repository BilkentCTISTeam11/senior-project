import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { AuditService } from '../audit/audit.service';
import {
  FAMILY_CONSTRAINTS,
  FAMILY_LABEL_PROBLEMS,
  FAMILY_LABEL_MAX_LENGTH,
  familyAxisAllowsColour,
  familyLabelProblem,
  familyUnionAxis,
  isAcceptableFamilyLabel,
  isPickerMember,
  isValidFamilyColourHex,
  normalizeFamilyLabel,
  type FamilyAxisName,
} from '../catalog/product-families';
import { type FamilyAxis, type Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { type AdminFamilyMemberResponse, type AdminFamilyResponse, type UpdateFamilyMemberDto } from './admin-product-family.dto';

/** Stable API error codes of the admin family edit; the web maps them in `admin.family.errors.<CODE>`. */
export const ADMIN_FAMILY_ERROR_CODES = {
  notMember: 'FAMILY_MEMBER_NOT_FOUND',
  empty: 'FAMILY_UPDATE_EMPTY',
  labelInvalid: 'FAMILY_LABEL_INVALID',
  labelTaken: 'FAMILY_LABEL_TAKEN',
  colourInvalid: 'FAMILY_COLOUR_INVALID',
  colourAxis: 'FAMILY_COLOUR_AXIS',
  axisInvalid: 'FAMILY_AXIS_INVALID',
  defaultRequired: 'FAMILY_DEFAULT_REQUIRED',
  defaultConflict: 'FAMILY_DEFAULT_CONFLICT',
  defaultNotVisible: 'FAMILY_DEFAULT_NOT_VISIBLE',
} as const;

/** The audit action of an admin family-member edit. */
export const FAMILY_MEMBER_UPDATE_ACTION = 'product.family_member_update';

/** More members than this are not listed (a family never has more than `FAMILY_MAX_MEMBERS`; this only bounds a corrupt one). */
const ADMIN_MEMBER_LIMIT = 100;

const MEMBER_SELECT = {
  productId: true,
  label: true,
  axis: true,
  colourHex: true,
  isDefault: true,
  sortOrder: true,
  product: {
    select: {
      slug: true,
      name: true,
      status: true,
      deletedAt: true,
      takenDownAt: true,
      images: { orderBy: { sortOrder: 'asc' as const }, take: 1, select: { url: true } },
    },
  },
} satisfies Prisma.ProductFamilyMemberSelect;

type MemberRecord = Prisma.ProductFamilyMemberGetPayload<{ select: typeof MEMBER_SELECT }>;

type FamilyDb = Pick<Prisma.TransactionClient, 'productFamilyMember'>;

/** A database error of the member CHECKs / unique indexes, found by constraint name (native pg) or message (Prisma adapter). */
function constraintOf(error: unknown): string | null {
  const names = [
    FAMILY_CONSTRAINTS.labelValid,
    FAMILY_CONSTRAINTS.colourHexValid,
    FAMILY_CONSTRAINTS.colourAxis,
    FAMILY_CONSTRAINTS.oneDefault,
    FAMILY_CONSTRAINTS.labelUnique,
  ];
  const seen = new Set<object>();
  const queue: unknown[] = [error];
  while (queue.length > 0 && seen.size < 12) {
    const node = queue.shift();
    if (typeof node !== 'object' || node === null || seen.has(node)) continue;
    seen.add(node);
    const e = node as Record<string, unknown>;
    if (typeof e.constraint === 'string' && names.includes(e.constraint as (typeof names)[number])) return e.constraint;
    for (const text of [e.message, e.originalMessage, typeof e.meta === 'object' && e.meta !== null ? JSON.stringify(e.meta) : undefined]) {
      if (typeof text !== 'string') continue;
      const hit = names.find((name) => text.includes(name));
      if (hit) return hit;
    }
    const meta = e.meta;
    queue.push(e.cause, e.driverAdapterError, e.originalError, typeof meta === 'object' && meta !== null ? (meta as Record<string, unknown>).driverAdapterError : undefined);
  }
  return null;
}

/**
 * Maps a database refusal of a member edit to its 4xx (the application checks come first, so this only fires for a race or a
 * rule the application layer does not mirror); anything else is returned unchanged for the global filter. Never a 500 for a
 * rule the admin can fix, and no SQL or constraint name reaches the body.
 */
export function mapFamilyMemberDbError(error: unknown): unknown {
  switch (constraintOf(error)) {
    case FAMILY_CONSTRAINTS.labelValid:
      return new BadRequestException({ code: ADMIN_FAMILY_ERROR_CODES.labelInvalid, message: 'The label is not acceptable.' });
    case FAMILY_CONSTRAINTS.colourHexValid:
      return new BadRequestException({ code: ADMIN_FAMILY_ERROR_CODES.colourInvalid, message: 'The colour must be #rrggbb.' });
    case FAMILY_CONSTRAINTS.colourAxis:
      return new BadRequestException({ code: ADMIN_FAMILY_ERROR_CODES.colourAxis, message: 'This axis does not carry a swatch colour.' });
    case FAMILY_CONSTRAINTS.oneDefault:
      return new ConflictException({ code: ADMIN_FAMILY_ERROR_CODES.defaultConflict, message: 'The family default changed meanwhile; reload and try again.' });
    case FAMILY_CONSTRAINTS.labelUnique:
      return new ConflictException({ code: ADMIN_FAMILY_ERROR_CODES.labelTaken, message: 'Another option of this family already has this label.' });
    default:
      return error;
  }
}

/**
 * Two labels are the same option when either the Turkish fold (İ/ı) or the default fold agrees, so "KOYU GRİ", "KOYU GRI" and
 * "Koyu Gri" cannot be three chips ("I" folds to "ı" in Turkish and to "i" in the default fold).
 */
export function sameFamilyLabel(a: string, b: string): boolean {
  return a.toLocaleLowerCase('tr-TR') === b.toLocaleLowerCase('tr-TR') || a.toLowerCase() === b.toLowerCase();
}

const toMember = (record: MemberRecord): AdminFamilyMemberResponse => {
  const p = record.product;
  const deleted = p.deletedAt !== null;
  return {
    id: record.productId,
    slug: p.slug,
    name: p.name,
    label: record.label,
    axis: record.axis as FamilyAxisName,
    colourHex: record.colourHex,
    isDefault: record.isDefault,
    sortOrder: record.sortOrder,
    status: deleted ? 'DELETED' : (p.status as 'DRAFT' | 'ACTIVE' | 'INACTIVE'),
    takenDown: p.takenDownAt !== null,
    visible: !deleted && p.status === 'ACTIVE' && p.takenDownAt === null,
    thumbnailUrl: p.images[0]?.url ?? null,
  };
};

/** Every member of a family for the admin (hidden and deleted ones too), in picker order. */
export async function adminFamilyOf(db: FamilyDb, familyId: string): Promise<AdminFamilyResponse> {
  const records = await db.productFamilyMember.findMany({
    where: { familyId },
    select: MEMBER_SELECT,
    orderBy: [{ sortOrder: 'asc' }, { productId: 'asc' }],
    take: ADMIN_MEMBER_LIMIT,
  });
  const members = records.map(toMember);
  return {
    id: familyId,
    axis: familyUnionAxis(members.map((m) => m.axis)),
    visibleCount: members.filter((m) => m.visible && isPickerMember(m.axis)).length,
    members,
  };
}

/** The family block of `GET admin/products/:id`, or null when the product is not a family member. */
export async function adminFamilyForProduct(db: FamilyDb, productId: string): Promise<AdminFamilyResponse | null> {
  const own = await db.productFamilyMember.findUnique({ where: { productId }, select: { familyId: true } });
  return own ? adminFamilyOf(db, own.familyId) : null;
}

/** The label with surrounding spaces removed and NFC applied (the form of every stored label), as the importer does. */
export const cleanFamilyLabel = (label: string): string => normalizeFamilyLabel(label.replace(/^ +| +$/g, ''));

function labelProblem(label: string): 'length' | 'forbidden_characters' | 'not_nfc' | null {
  if (isAcceptableFamilyLabel(label)) return null;
  const problem = familyLabelProblem(label);
  if (problem === FAMILY_LABEL_PROBLEMS.forbiddenCharacters) return 'forbidden_characters';
  if (problem === FAMILY_LABEL_PROBLEMS.notNfc) return 'not_nfc';
  return 'length';
}

@Injectable()
export class AdminProductFamilyService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  forProduct(productId: string): Promise<AdminFamilyResponse | null> {
    return adminFamilyForProduct(this.prisma, productId);
  }

  /**
   * Edits the label, swatch colour, axis, sort order or default of one family member, with an audit row in the same
   * transaction. The family row is locked for the transaction, so two admins editing one family are serialised (the
   * default switch and the label uniqueness check cannot race). A request that changes nothing answers the current family
   * without an audit row. The product `name` is never rewritten.
   */
  async updateMember(productId: string, dto: UpdateFamilyMemberDto, actorId: string): Promise<AdminFamilyResponse> {
    if (dto.label === undefined && dto.axis === undefined && dto.colourHex === undefined && dto.sortOrder === undefined && dto.isDefault === undefined) {
      throw new BadRequestException({ code: ADMIN_FAMILY_ERROR_CODES.empty, message: 'Send at least one field to change.' });
    }
    const label = dto.label === undefined ? undefined : cleanFamilyLabel(dto.label);
    if (label !== undefined) {
      const problem = labelProblem(label);
      if (problem) {
        throw new BadRequestException({
          code: ADMIN_FAMILY_ERROR_CODES.labelInvalid,
          message: `The label must be 1 to ${FAMILY_LABEL_MAX_LENGTH} characters without control characters.`,
          details: { reason: problem },
        });
      }
    }
    const colourHex = dto.colourHex === undefined || dto.colourHex === null ? dto.colourHex : dto.colourHex.toLowerCase();
    if (typeof colourHex === 'string' && !isValidFamilyColourHex(colourHex)) {
      throw new BadRequestException({ code: ADMIN_FAMILY_ERROR_CODES.colourInvalid, message: 'The colour must be written as #rrggbb.' });
    }
    if (dto.axis !== undefined && !isPickerMember(dto.axis)) {
      throw new BadRequestException({ code: ADMIN_FAMILY_ERROR_CODES.axisInvalid, message: 'This axis cannot be used for an option.' });
    }

    try {
      return await this.prisma.$transaction(async (tx) => {
        const first = await tx.productFamilyMember.findUnique({ where: { productId }, select: { familyId: true } });
        if (!first) throw this.notMember();
        // One writer per family at a time.
        await tx.$queryRaw`SELECT id FROM product_families WHERE id = ${first.familyId} FOR UPDATE`;
        const current = await tx.productFamilyMember.findUnique({
          where: { productId },
          select: { ...MEMBER_SELECT, familyId: true, product: { select: { ...MEMBER_SELECT.product.select, vendorId: true } } },
        });
        if (!current || current.familyId !== first.familyId || current.product.deletedAt !== null) throw this.notMember();

        const next = {
          label: label ?? current.label,
          axis: (dto.axis ?? current.axis) as FamilyAxisName,
          colourHex: colourHex === undefined ? current.colourHex : colourHex,
          sortOrder: dto.sortOrder ?? current.sortOrder,
          isDefault: dto.isDefault ?? current.isDefault,
        };
        if (!isPickerMember(next.axis)) {
          throw new BadRequestException({ code: ADMIN_FAMILY_ERROR_CODES.axisInvalid, message: 'This axis cannot be used for an option.' });
        }
        if (next.colourHex !== null && !familyAxisAllowsColour(next.axis)) {
          throw new BadRequestException({ code: ADMIN_FAMILY_ERROR_CODES.colourAxis, message: 'This axis does not carry a swatch colour; clear the colour or pick a colour axis.' });
        }
        if (dto.isDefault === false && current.isDefault) {
          throw new BadRequestException({ code: ADMIN_FAMILY_ERROR_CODES.defaultRequired, message: 'A family keeps its default until another option is made the default.' });
        }

        // A default that customers cannot see has no effect (the public read falls back to the first visible option).
        const visible = current.product.status === 'ACTIVE' && current.product.takenDownAt === null;
        if (dto.isDefault === true && !current.isDefault && !visible) {
          throw new BadRequestException({ code: ADMIN_FAMILY_ERROR_CODES.defaultNotVisible, message: 'Only an option customers can see can be made the default.' });
        }

        const changes: Record<string, { from: unknown; to: unknown }> = {};
        if (next.label !== current.label) changes.label = { from: current.label, to: next.label };
        if (next.axis !== current.axis) changes.axis = { from: current.axis, to: next.axis };
        if (next.colourHex !== current.colourHex) changes.colourHex = { from: current.colourHex, to: next.colourHex };
        if (next.sortOrder !== current.sortOrder) changes.sortOrder = { from: current.sortOrder, to: next.sortOrder };
        if (next.isDefault !== current.isDefault) changes.isDefault = { from: current.isDefault, to: next.isDefault };
        if (Object.keys(changes).length === 0) return adminFamilyOf(tx, first.familyId);

        if (changes.label) {
          const siblings = await tx.productFamilyMember.findMany({ where: { familyId: first.familyId, productId: { not: productId } }, select: { label: true } });
          if (siblings.some((s) => sameFamilyLabel(s.label, next.label))) {
            throw new ConflictException({ code: ADMIN_FAMILY_ERROR_CODES.labelTaken, message: 'Another option of this family already has this label.' });
          }
        }
        let previousDefault: string | null = null;
        if (changes.isDefault && next.isDefault) {
          // The partial unique index is not deferrable: clear the old default first, then set the new one.
          const old = await tx.productFamilyMember.findFirst({ where: { familyId: first.familyId, isDefault: true, productId: { not: productId } }, select: { productId: true } });
          previousDefault = old?.productId ?? null;
          if (old) await tx.productFamilyMember.update({ where: { productId: old.productId }, data: { isDefault: false } });
        }
        await tx.productFamilyMember.update({
          where: { productId },
          data: {
            ...(changes.label ? { label: next.label } : {}),
            ...(changes.axis ? { axis: next.axis as FamilyAxis } : {}),
            ...(changes.colourHex ? { colourHex: next.colourHex } : {}),
            ...(changes.sortOrder ? { sortOrder: next.sortOrder } : {}),
            ...(changes.isDefault ? { isDefault: next.isDefault } : {}),
          },
        });
        await this.audit.record(
          {
            actorId,
            action: FAMILY_MEMBER_UPDATE_ACTION,
            targetType: 'product',
            targetId: productId,
            targetLabel: current.product.name,
            metadata: {
              familyId: first.familyId,
              vendorId: current.product.vendorId,
              changes: changes as Prisma.InputJsonObject,
              ...(previousDefault ? { previousDefaultProductId: previousDefault } : {}),
              nameUnchanged: true,
            },
          },
          tx,
        );
        // The cleared default gets its own row, so a search of the log by that product finds the change.
        if (previousDefault) {
          const old = await tx.product.findUnique({ where: { id: previousDefault }, select: { name: true, vendorId: true } });
          await this.audit.record(
            {
              actorId,
              action: FAMILY_MEMBER_UPDATE_ACTION,
              targetType: 'product',
              targetId: previousDefault,
              targetLabel: old?.name ?? null,
              metadata: {
                familyId: first.familyId,
                vendorId: old?.vendorId ?? current.product.vendorId,
                changes: { isDefault: { from: true, to: false } },
                newDefaultProductId: productId,
                nameUnchanged: true,
              },
            },
            tx,
          );
        }
        return adminFamilyOf(tx, first.familyId);
      });
    } catch (error) {
      throw mapFamilyMemberDbError(error);
    }
  }

  private notMember(): NotFoundException {
    return new NotFoundException({ code: ADMIN_FAMILY_ERROR_CODES.notMember, message: 'This product does not belong to a product family.' });
  }
}
