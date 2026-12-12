import { randomBytes } from 'node:crypto';
import { BadRequestException, ConflictException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { MAX_DOCUMENT_BYTES, sniffDocument } from '../common/document-file';
import { uploadFileName } from '../common/upload-name';
import { claimLost } from '../common/claim';
import {
  type Prisma,
  ProfessionalStatus,
  type ProfessionalTitle,
  Role,
} from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { PrivateStorageService } from '../storage/private-storage.service';

/** KVKK minimum: a few proof files per application, deleted when it is decided or withdrawn. */
export const MAX_PROFESSIONAL_DOCUMENTS = 3;
export { MAX_DOCUMENT_BYTES };

/** The statuses a user may (re)submit from; APPROVED must withdraw first, PENDING edits in place. */
const SUBMITTABLE: readonly ProfessionalStatus[] = [
  ProfessionalStatus.PENDING,
  ProfessionalStatus.REJECTED,
  ProfessionalStatus.REVOKED,
];

export interface ProfessionalInput {
  title: ProfessionalTitle;
  officeName?: string | null;
  city?: string | null;
  registrationNo?: string | null;
  websiteUrl?: string | null;
}

export type ProfessionalAction = 'approve' | 'reject' | 'revoke';

/** The only admin moves; anything else answers 409 PROFESSIONAL_TRANSITION. */
export const PROFESSIONAL_TRANSITIONS: Record<ProfessionalAction, { from: ProfessionalStatus; to: ProfessionalStatus }> = {
  approve: { from: ProfessionalStatus.PENDING, to: ProfessionalStatus.APPROVED },
  reject: { from: ProfessionalStatus.PENDING, to: ProfessionalStatus.REJECTED },
  revoke: { from: ProfessionalStatus.APPROVED, to: ProfessionalStatus.REVOKED },
};

const DOCUMENT_SELECT = { id: true, name: true, size: true, contentType: true, createdAt: true } as const;

const clean = (v: string | null | undefined): string | null => {
  const t = v?.trim();
  return t ? t : null;
};

/**
 * PRO-V1-1 (docs/tasks/pro/PRO-V1-1-professional-profile.md): the optional, admin-reviewed professional profile.
 *
 * This service is THE gate for everything that must follow verification and never payment (docs/strategy/02 §3): the
 * verified-professional badge today; the professional inquiry label (v1-6) and trade prices (v2-16) later. A Pro plan
 * (`PlanDefinition.proTools`) never makes anyone verified.
 */
@Injectable()
export class ProfessionalService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: PrivateStorageService,
  ) {}

  /** Verified = an APPROVED profile of a live END_USER account. */
  async isVerified(userId: string, db: Pick<Prisma.TransactionClient, 'professionalProfile'> = this.prisma): Promise<boolean> {
    const n = await db.professionalProfile.count({
      where: { userId, status: ProfessionalStatus.APPROVED, user: { role: Role.END_USER, deletedAt: null } },
    });
    return n > 0;
  }

  /** The verified subset of `userIds` (one query for a list, e.g. the vendor inbox). */
  async verifiedIds(userIds: readonly string[]): Promise<Set<string>> {
    const ids = [...new Set(userIds)];
    if (!ids.length) return new Set();
    const rows = await this.prisma.professionalProfile.findMany({
      where: { userId: { in: ids }, status: ProfessionalStatus.APPROVED, user: { role: Role.END_USER, deletedAt: null } },
      select: { userId: true },
    });
    return new Set(rows.map((r) => r.userId));
  }

  /** The applicant's own view (status, decision reason, documents); null when they never applied or withdrew. */
  async own(userId: string) {
    const row = await this.prisma.professionalProfile.findUnique({
      where: { userId },
      include: { documents: { orderBy: { createdAt: 'asc' }, select: DOCUMENT_SELECT } },
    });
    if (!row) return null;
    return {
      title: row.title,
      officeName: row.officeName,
      city: row.city,
      registrationNo: row.registrationNo,
      websiteUrl: row.websiteUrl,
      status: row.status,
      verified: row.status === ProfessionalStatus.APPROVED,
      submittedAt: row.submittedAt,
      decidedAt: row.decidedAt,
      // Shown to the applicant on reject and revoke only (an approval note stays in the audit log).
      decisionReason: row.status === ProfessionalStatus.REJECTED || row.status === ProfessionalStatus.REVOKED ? row.decisionReason : null,
      documents: row.documents,
      maxDocuments: MAX_PROFESSIONAL_DOCUMENTS,
      editable: (SUBMITTABLE as readonly string[]).includes(row.status),
      documentsEditable: row.status === ProfessionalStatus.PENDING,
    };
  }

  /**
   * Apply, edit a pending application, or re-apply after a rejection or revocation (→ PENDING, decision cleared).
   * An APPROVED profile is not edited in place: what was verified must not change silently (withdraw and re-apply).
   */
  async submit(userId: string, input: ProfessionalInput) {
    const data = {
      title: input.title,
      officeName: clean(input.officeName),
      city: clean(input.city),
      registrationNo: clean(input.registrationNo),
      websiteUrl: clean(input.websiteUrl),
    };
    await this.prisma.$transaction(async (tx) => {
      const [row] = await tx.$queryRaw<{ status: ProfessionalStatus }[]>`
        SELECT status FROM professional_profiles WHERE user_id = ${userId} FOR UPDATE`;
      if (!row) {
        await tx.professionalProfile.create({ data: { userId, ...data } });
        return;
      }
      if (!(SUBMITTABLE as readonly string[]).includes(row.status)) {
        throw new ConflictException({ code: 'PROFESSIONAL_APPROVED', message: 'A verified profile cannot be edited; withdraw it and apply again.' });
      }
      const resubmit = row.status !== ProfessionalStatus.PENDING;
      await tx.professionalProfile.update({
        where: { userId },
        data: {
          ...data,
          status: ProfessionalStatus.PENDING,
          ...(resubmit ? { submittedAt: new Date(), decidedAt: null, decidedById: null, decisionReason: null } : {}),
        },
      });
    });
    return this.own(userId);
  }

  /** The user removes the profile and its documents entirely (any status): the badge goes with it. */
  async withdraw(userId: string): Promise<void> {
    const keys = await this.prisma.$transaction(async (tx) => {
      const docs = await tx.professionalDocument.findMany({ where: { userId }, select: { key: true } });
      const removed = await tx.professionalProfile.deleteMany({ where: { userId } });
      if (removed.count === 0) throw new NotFoundException({ code: 'NOT_FOUND', message: 'No professional profile.' });
      return docs.map((d) => d.key);
    });
    await this.deleteObjects(keys);
  }

  async uploadDocument(userId: string, file: { buffer: Buffer; originalname: string; size: number } | undefined) {
    if (!file) throw new BadRequestException({ code: 'FILE_REQUIRED', message: 'Attach a PDF or image.' });
    const type = sniffDocument(file.buffer);
    if (!type) throw new BadRequestException({ code: 'FILE_TYPE', message: 'Only PDF, JPG or PNG files are accepted.' });
    // Fail before the upload when there is nothing to attach to (the transaction checks again under the lock).
    await this.assertPendingExists(userId);
    this.assertStorage();
    const key = `professionals/${userId}/documents/${Date.now().toString(36)}-${randomBytes(6).toString('hex')}.${type.ext}`;
    await this.storage.put(key, file.buffer, type.contentType);
    try {
      return await this.prisma.$transaction(async (tx) => {
        await this.lockPending(tx, userId);
        const count = await tx.professionalDocument.count({ where: { userId } });
        if (count >= MAX_PROFESSIONAL_DOCUMENTS) {
          throw new BadRequestException({ code: 'DOCUMENTS_LIMIT', message: `At most ${MAX_PROFESSIONAL_DOCUMENTS} documents.` });
        }
        return tx.professionalDocument.create({
          data: { userId, key, name: uploadFileName(file.originalname).slice(0, 120), size: file.size, contentType: type.contentType },
          select: DOCUMENT_SELECT,
        });
      });
    } catch (err) {
      await this.storage.delete(key).catch(() => undefined);
      throw err;
    }
  }

  async removeDocument(userId: string, id: string): Promise<void> {
    const removed = await this.prisma.$transaction(async (tx) => {
      await this.lockPending(tx, userId);
      const doc = await tx.professionalDocument.findFirst({ where: { id, userId } });
      if (!doc) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Document not found.' });
      await tx.professionalDocument.delete({ where: { id } });
      return doc;
    });
    await this.deleteObjects([removed.key]);
  }

  async ownDocumentLink(userId: string, id: string) {
    const doc = await this.prisma.professionalDocument.findFirst({ where: { id, userId } });
    if (!doc) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Document not found.' });
    return { url: await this.presign(doc.key), name: doc.name };
  }

  /** A 5-minute link to a proof document (the private bucket has no public URL). */
  async presign(key: string): Promise<string> {
    this.assertStorage();
    return this.storage.presignGet(key);
  }

  /** Proof documents live only in the private bucket (M9-1a); without S3_PRIVATE_BUCKET they are refused, not stored publicly. */
  private assertStorage(): void {
    if (!this.storage.enabled) {
      throw new ServiceUnavailableException({ code: 'PRIVATE_STORAGE_OFF', message: 'Document upload is not available right now.' });
    }
  }

  /**
   * An admin decision. The claim (`updateMany` on the expected status) makes concurrent decisions safe; the audit callback
   * runs in the same transaction. KVKK: every decision deletes the proof documents; reject and revoke also clear the
   * registration number. Returns the storage keys deleted with the rows (objects are removed after the commit).
   */
  async decide(
    userId: string,
    action: ProfessionalAction,
    adminId: string,
    reason: string | null,
    record: (tx: Prisma.TransactionClient, label: string) => Promise<unknown>,
  ) {
    const { from, to } = PROFESSIONAL_TRANSITIONS[action];
    const decidedAt = new Date();
    const { row, keys } = await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.professionalProfile.updateMany({
        where: { userId, status: from, user: { role: Role.END_USER, deletedAt: null } },
        data: {
          status: to,
          decidedAt,
          decidedById: adminId,
          decisionReason: reason,
          ...(action === 'approve' ? {} : { registrationNo: null }),
        },
      });
      if (claimed.count === 0) {
        const exists = (await tx.professionalProfile.count({ where: { userId } })) > 0;
        throw claimLost(exists, { code: 'PROFESSIONAL_TRANSITION', message: `Only a ${from} profile can be ${to.toLowerCase()}.` }, 'Professional profile not found.');
      }
      const docs = await tx.professionalDocument.findMany({ where: { userId }, select: { key: true } });
      await tx.professionalDocument.deleteMany({ where: { userId } });
      const row = await tx.professionalProfile.findUniqueOrThrow({
        where: { userId },
        select: { userId: true, status: true, decidedAt: true, user: { select: { name: true, email: true } } },
      });
      await record(tx, row.user.name);
      return { row, keys: docs.map((d) => d.key) };
    });
    await this.deleteObjects(keys);
    return row;
  }

  /** Account deletion (M9-3D): the profile and its documents go with the anonymisation. */
  async purgeForAccount(tx: Prisma.TransactionClient, userId: string): Promise<string[]> {
    const docs = await tx.professionalDocument.findMany({ where: { userId }, select: { key: true } });
    await tx.professionalProfile.deleteMany({ where: { userId } });
    return docs.map((d) => d.key);
  }

  async deleteObjects(keys: readonly string[]): Promise<void> {
    // Best effort: a leftover object sits in the private bucket under an unguessable key with no row pointing at it.
    if (!this.storage.enabled) return;
    await Promise.all(keys.map((k) => this.storage.delete(k).catch(() => undefined)));
  }

  private async assertPendingExists(userId: string): Promise<void> {
    const row = await this.prisma.professionalProfile.findUnique({ where: { userId }, select: { status: true } });
    if (row?.status !== ProfessionalStatus.PENDING) throw this.notPending(!!row);
  }

  /** Locks the profile row: concurrent uploads count one after the other and a decision taken meanwhile is seen. */
  private async lockPending(tx: Prisma.TransactionClient, userId: string): Promise<void> {
    const [row] = await tx.$queryRaw<{ status: ProfessionalStatus }[]>`
      SELECT status FROM professional_profiles WHERE user_id = ${userId} FOR UPDATE`;
    if (row?.status !== ProfessionalStatus.PENDING) throw this.notPending(!!row);
  }

  private notPending(exists: boolean) {
    return exists
      ? new ConflictException({ code: 'PROFESSIONAL_NOT_PENDING', message: 'Documents can only change while the application is pending.' })
      : new NotFoundException({ code: 'NOT_FOUND', message: 'Apply first, then attach documents.' });
  }
}
