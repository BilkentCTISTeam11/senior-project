import { ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { closeAllSessions, lockSessions } from '../auth/events/close-sessions';
import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsEmail, IsString, MaxLength } from 'class-validator';
import { AuditService } from '../audit/audit.service';
import { AuthService } from '../auth/auth.service';
import { Prisma, UserTokenType } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { maskEmail } from './admin-users.controller';

/**
 * CV2-16b1a §8: the pinned placeholder owner e-mail of each importer-bound vendor, by its `catalog_import_vendors.slug`
 * (mirrors `packages/catalog-manifest/data/seed-import-defaults.json` `vendors[]`; a unit test asserts equality, so the
 * large seed-import data never loads into the API).
 */
export const IMPORTER_PLACEHOLDER_EMAILS: Readonly<Record<string, string>> = {
  'renoda-acik-katalog': 'renoda-acik-katalog@renoda.invalid',
  'renoda-studyo': 'renoda-studyo@renoda.invalid',
};

export const BIND_OWNER_ACTION = 'vendor.bind_owner';

/** `lower(trim())`; applied before validation, so the stored and compared address is the normalised one. */
export const normaliseEmail = (value: unknown): unknown =>
  typeof value === 'string' ? value.trim().toLowerCase() : value;

export class BindOwnerDto {
  @ApiProperty({
    example: 'owner@example.com',
    description: 'The mailbox that takes over the vendor (lower-cased and trimmed).',
  })
  @Transform(({ value }) => normaliseEmail(value))
  @IsString()
  @IsEmail()
  @MaxLength(254)
  email!: string;
}

export interface BindOwnerResult {
  vendorId: string;
  email: string;
  emailVerified: false;
  rebind: boolean;
}

const conflict = (code: string, message: string) => new ConflictException({ code, message });

/**
 * CV2-16b1a §8 / §10 step 7: a superadmin hands an importer-bound vendor (whose owner is still the importer's placeholder
 * user) to a real mailbox. The owner user keeps its id (no user id in the repo); its e-mail changes, it stays unverified
 * until the owner sets a password from the reset mail, and the decision is audited in the same transaction. The reset token
 * is created in that transaction too (it commits atomically with the e-mail change, so no window leaves the new address
 * without a link or lets an older link survive); the mail goes out only after the commit, and a failing mail never rolls the
 * binding back.
 */
@Injectable()
export class AdminVendorBindOwnerService {
  private readonly log = new Logger(AdminVendorBindOwnerService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly auth: AuthService,
  ) {}

  async bindOwner(vendorId: string, rawEmail: string, actorId: string): Promise<BindOwnerResult> {
    const email = String(normaliseEmail(rawEmail));
    const result = await this.prisma
      .$transaction(async (tx) => {
        const vendor = await tx.vendorProfile.findUnique({
          where: { id: vendorId },
          select: {
            id: true,
            companyName: true,
            catalogImportVendor: { select: { slug: true } },
            user: { select: { id: true, name: true, email: true, emailVerified: true, role: true } },
          },
        });
        if (!vendor)
          throw new NotFoundException({ code: 'NOT_FOUND', message: 'Vendor not found.' });
        if (!vendor.catalogImportVendor)
          throw conflict(
            'VENDOR_NOT_IMPORTED',
            'Only a vendor created by the catalogue importer can be bound.',
          );
        const owner = vendor.user;
        // Before the first write; the claim below still holds against what was read above.
        await lockSessions(tx, owner.id);
        const placeholder = IMPORTER_PLACEHOLDER_EMAILS[vendor.catalogImportVendor.slug];
        let rebind = false;
        if (placeholder === undefined || owner.email !== placeholder) {
          // A re-bind is allowed only while the previous binding was never completed (no password set from the reset
          // mail, so the address is still unverified) and that binding was itself made here.
          const bound =
            !owner.emailVerified &&
            (await tx.adminAuditLog.count({
              where: { action: BIND_OWNER_ACTION, targetType: 'vendor', targetId: vendor.id },
            })) > 0;
          if (!bound)
            throw conflict('VENDOR_ALREADY_BOUND', 'This vendor already has a real owner.');
          rebind = true;
        }
        const taken = await tx.user.findFirst({
          // Any user, soft-deleted ones included: their address stays reserved.
          where: { email: { equals: email, mode: 'insensitive' }, id: { not: owner.id } },
          select: { id: true },
        });
        if (taken) throw conflict('EMAIL_TAKEN', 'This e-mail address belongs to another account.');
        // Claimed on the state just read, so a concurrent bind (or a completed reset) cannot be overwritten.
        const claimed = await tx.user.updateMany({
          where: { id: owner.id, email: owner.email, emailVerified: owner.emailVerified },
          data: { email, emailVerified: false },
        });
        if (claimed.count !== 1)
          throw conflict('VENDOR_ALREADY_BOUND', 'The owner changed meanwhile; reload and retry.');
        // A link already mailed to a previous address must not open the account any more; no session may survive.
        await tx.userToken.updateMany({
          where: {
            userId: owner.id,
            usedAt: null,
            type: { in: [UserTokenType.PASSWORD_RESET, UserTokenType.EMAIL_VERIFY] },
          },
          data: { usedAt: new Date() },
        });
        await closeAllSessions(tx, owner.id);
        // The new link, created after the revocation above, commits with the binding.
        const resetToken = await this.auth.issuePasswordResetToken(tx, owner.id);
        await this.audit.record(
          {
            actorId,
            action: BIND_OWNER_ACTION,
            targetType: 'vendor',
            targetId: vendor.id,
            targetLabel: vendor.companyName,
            metadata: {
              before: { email: maskEmail(owner.email) },
              after: { email: maskEmail(email) },
              rebind,
            },
          },
          tx,
        );
        return {
          binding: { vendorId: vendor.id, email, emailVerified: false as const, rebind },
          ownerName: owner.name,
          ownerRole: owner.role,
          resetToken,
        };
      })
      .catch((error: unknown) => {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')
          throw conflict('EMAIL_TAKEN', 'This e-mail address belongs to another account.');
        throw error;
      });

    // After the commit only, detached so a slow or failing mail never delays or undoes the binding (it is logged).
    const { binding, ownerName, ownerRole, resetToken } = result;
    void Promise.resolve()
      .then(() => this.auth.sendPasswordResetMail(binding.email, ownerName, resetToken, ownerRole))
      .catch((error: unknown) =>
        this.log.error(
          { err: error, vendorId: binding.vendorId },
          'bind-owner: password reset mail failed',
        ),
      );
    return binding;
  }
}
