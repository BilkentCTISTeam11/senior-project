import { randomBytes } from 'node:crypto';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { UUID_LOWER } from '../capture/object-crops';
import { MAX_DOCUMENT_BYTES, sniffDocument } from '../common/document-file';
import { uploadFileName } from '../common/upload-name';
import {
  FileBucket,
  type Prisma,
  ProfessionalStatus,
  type ProfessionalTitle,
  Role,
  UserStatus,
} from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { addPendingFileDeletions } from '../projects/pending-file-deletions';
import { PendingFileDeletionsService } from '../projects/pending-file-deletions.service';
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

/**
 * The folder of one account's documents in the private bucket: every upload goes there and the account purge clears it (GENEL-10).
 * The id must be a real account id, so the prefix can never name more than one account.
 */
function documentsPrefix(userId: string): string {
  if (!UUID_LOWER.test(userId)) throw new Error('professional documents: the account id must be a lower-case UUID');
  return `professionals/${userId}/documents/`;
}

const DOCUMENT_SELECT = { id: true, name: true, size: true, contentType: true, createdAt: true } as const;

/**
 * The badge filter: APPROVED, a live END_USER account with a verified e-mail. A suspension is in force while `status = SUSPENDED` and `suspendedUntil` is null or in the future (the
 * rule of the auth guard and `GET /admin/users`); an expired suspension no longer hides the badge.
 */
export function verifiedWhere(now: Date): Prisma.ProfessionalProfileWhereInput {
  return {
    status: ProfessionalStatus.APPROVED,
    user: {
      role: Role.END_USER,
      deletedAt: null,
      // Smoke B3: an account whose e-mail is not verified never shows the badge (also guards rows approved before the rule).
      emailVerified: true,
      OR: [{ status: UserStatus.ACTIVE }, { suspendedUntil: { lte: now } }],
    },
  };
}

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
  private readonly log = new Logger(ProfessionalService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: PrivateStorageService,
    private readonly fileDeletions: PendingFileDeletionsService,
  ) {}

  /** Verified = an APPROVED profile of a live END_USER account (not deleted, no suspension in force). */
  async isVerified(userId: string, db: Pick<Prisma.TransactionClient, 'professionalProfile'> = this.prisma): Promise<boolean> {
    const n = await db.professionalProfile.count({ where: { userId, ...verifiedWhere(new Date()) } });
    return n > 0;
  }

  /** The verified subset of `userIds` (one query for a list, e.g. the vendor inbox). */
  async verifiedIds(userIds: readonly string[]): Promise<Set<string>> {
    const ids = [...new Set(userIds)];
    if (!ids.length) return new Set();
    const rows = await this.prisma.professionalProfile.findMany({
      where: { userId: { in: ids }, ...verifiedWhere(new Date()) },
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
      // Smoke B2: a rejected or revoked applicant adds the missing proof before re-applying.
      documentsEditable: (SUBMITTABLE as readonly string[]).includes(row.status),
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
      // The account row first, held to the end: an application sent while the account is being deleted either commits before the
      // anonymisation, which then removes it, or waits for it and is refused (GENEL-10).
      const [account] = await tx.$queryRaw<{ email_verified: boolean; deleted_at: Date | null }[]>`
        SELECT email_verified, deleted_at FROM users WHERE id = ${userId} FOR SHARE`;
      if (!account?.email_verified || account.deleted_at) {
        throw new ForbiddenException({ code: 'EMAIL_NOT_VERIFIED', message: 'Verify your e-mail address before applying.' });
      }
      // Two first submissions at once: one inserts, the other does nothing and then waits on the row lock below.
      const inserted = await tx.$executeRaw`
        INSERT INTO professional_profiles (user_id, title, updated_at)
        VALUES (${userId}, ${data.title}::"ProfessionalTitle", now())
        ON CONFLICT (user_id) DO NOTHING`;
      const [row] = await tx.$queryRaw<{ status: ProfessionalStatus }[]>`
        SELECT status FROM professional_profiles WHERE user_id = ${userId} FOR UPDATE`;
      if (!row) throw new NotFoundException({ code: 'NOT_FOUND', message: 'No professional profile.' });
      if (inserted === 1) {
        await tx.professionalProfile.update({ where: { userId }, data });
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
      const removed = await this.removeProfile(tx, userId);
      if (!removed) throw new NotFoundException({ code: 'NOT_FOUND', message: 'No professional profile.' });
      return removed;
    });
    await this.deleteObjects(keys);
  }

  async uploadDocument(userId: string, file: { buffer: Buffer; originalname: string; size: number } | undefined) {
    if (!file) throw new BadRequestException({ code: 'FILE_REQUIRED', message: 'Attach a PDF or image.' });
    const type = sniffDocument(file.buffer);
    if (!type) throw new BadRequestException({ code: 'FILE_TYPE', message: 'Only PDF, JPG or PNG files are accepted.' });
    // Fail before the upload when there is nothing to attach to (the transaction checks again under the lock).
    await this.assertEditableExists(userId);
    this.assertStorage();
    const key = `${documentsPrefix(userId)}${Date.now().toString(36)}-${randomBytes(6).toString('hex')}.${type.ext}`;
    // GENEL-21: a refused upload deletes its file, or records it; after a lost answer the daily job asks whether the row is there.
    return this.fileDeletions.withNewFiles(async (files) => {
      await files.store(key, () => this.storage.put(key, file.buffer, type.contentType));
      return files.commit(async (tx) => {
        await this.lockEditable(tx, userId);
        const count = await tx.professionalDocument.count({ where: { userId } });
        if (count >= MAX_PROFESSIONAL_DOCUMENTS) {
          throw new BadRequestException({ code: 'DOCUMENTS_LIMIT', message: `At most ${MAX_PROFESSIONAL_DOCUMENTS} documents.` });
        }
        return tx.professionalDocument.create({
          data: { userId, key, name: uploadFileName(file.originalname).slice(0, 120), size: file.size, contentType: type.contentType },
          select: DOCUMENT_SELECT,
        });
      });
    }, FileBucket.PRIVATE);
  }

  async removeDocument(userId: string, id: string): Promise<void> {
    const removed = await this.prisma.$transaction(async (tx) => {
      await this.lockEditable(tx, userId);
      const doc = await tx.professionalDocument.findFirst({ where: { id, userId } });
      if (!doc) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Document not found.' });
      await tx.professionalDocument.delete({ where: { id } });
      await addPendingFileDeletions(tx, FileBucket.PRIVATE, [doc.key]);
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
   * registration number. The files are recorded with the rows' removal and deleted after the commit.
   */
  async decide(
    userId: string,
    action: ProfessionalAction,
    adminId: string,
    reason: string | null,
    record: (tx: Prisma.TransactionClient, label: string) => Promise<unknown>,
    /** The `updatedAt` the admin reviewed; a profile edited since then answers 409 PROFESSIONAL_CHANGED. */
    expectedUpdatedAt?: Date,
  ) {
    const { from, to } = PROFESSIONAL_TRANSITIONS[action];
    const decidedAt = new Date();
    const { row, keys } = await this.prisma.$transaction(async (tx) => {
      // Lock the row and check under the lock (no reliance on how a relation filter compiles in updateMany): of two
      // concurrent decisions the second waits here and then sees the first one's status.
      const [locked] = await tx.$queryRaw<
        { status: ProfessionalStatus; updated_at: Date; role: Role; deleted_at: Date | null; email_verified: boolean }[]
      >`
        SELECT p.status, p.updated_at, u.role, u.deleted_at, u.email_verified
          FROM professional_profiles p JOIN users u ON u.id = p.user_id
         WHERE p.user_id = ${userId}
           FOR UPDATE OF p`;
      if (!locked || locked.role !== Role.END_USER || locked.deleted_at) {
        // Smoke B4: usually the applicant withdrew meanwhile; the admin client explains it and refreshes the queue.
        throw new NotFoundException({ code: 'PROFESSIONAL_NOT_FOUND', message: 'The application was withdrawn or no longer exists.' });
      }
      if (locked.status !== from) {
        throw new ConflictException({ code: 'PROFESSIONAL_TRANSITION', message: `Only a ${from} profile can be ${to.toLowerCase()}.` });
      }
      if (action === 'approve' && !locked.email_verified) {
        throw new ConflictException({ code: 'PROFESSIONAL_EMAIL_UNVERIFIED', message: 'The applicant has not verified their e-mail address yet.' });
      }
      if (expectedUpdatedAt && locked.updated_at.getTime() !== expectedUpdatedAt.getTime()) {
        throw new ConflictException({ code: 'PROFESSIONAL_CHANGED', message: 'The application changed since you opened it; review it again.' });
      }
      await tx.professionalProfile.update({
        where: { userId },
        data: {
          status: to,
          decidedAt,
          decidedById: adminId,
          decisionReason: reason,
          ...(action === 'approve' ? {} : { registrationNo: null }),
        },
      });
      const keys = await this.recordDocuments(tx, userId);
      await tx.professionalDocument.deleteMany({ where: { userId } });
      const row = await tx.professionalProfile.findUniqueOrThrow({
        where: { userId },
        select: { userId: true, status: true, decidedAt: true, user: { select: { name: true, email: true } } },
      });
      await record(tx, row.user.name);
      return { row, keys };
    });
    await this.deleteObjects(keys);
    return row;
  }

  /**
   * Account deletion (M9-3D): the profile goes, its document rows cascade; the files go through `purgeDocuments`, and the daily job
   * finishes them if the deletion stops before that.
   */
  async purgeForAccount(tx: Prisma.TransactionClient, userId: string): Promise<void> {
    // Waits for an upload that holds the row; one that comes later finds no row and removes or records its own file.
    await this.removeProfile(tx, userId);
  }

  /**
   * GENEL-10, account deletion: deletes every stored document of the account, by its folder and not by rows, so it finds the
   * files after the rows are gone and is safe to repeat. Call it outside any transaction (it talks to storage). Never throws:
   * `pending` means something may be left and the caller tries again. The log holds counts and error names only.
   */
  async purgeDocuments(userId: string): Promise<'done' | 'pending'> {
    // Without a private bucket no document can be stored (`assertStorage`).
    if (!this.storage.enabled) return 'done';
    try {
      const keys = await this.storage.list(documentsPrefix(userId));
      let failed = 0;
      for (const key of keys) await this.storage.delete(key).catch(() => failed++);
      if (failed) this.log.warn({ event: 'professional.documents_delete_failed', failed });
      return failed ? 'pending' : 'done';
    } catch (err) {
      this.log.warn({ event: 'professional.documents_list_failed', err: (err as Error).name });
      return 'pending';
    }
  }

  /** Removes the profile and its document rows and records the files. Returns their keys, or null without a profile. */
  private async removeProfile(tx: Prisma.TransactionClient, userId: string): Promise<string[] | null> {
    // Lock first: an upload holding the row commits before the keys are read, so its file is recorded too.
    const [row] = await tx.$queryRaw<{ user_id: string }[]>`SELECT user_id FROM professional_profiles WHERE user_id = ${userId} FOR UPDATE`;
    if (!row) return null;
    const keys = await this.recordDocuments(tx, userId);
    await tx.professionalProfile.delete({ where: { userId } });
    return keys;
  }

  /** GENEL-21: records every document of the account as a file that has to go. Call it with the profile row locked, before the document rows go. */
  private async recordDocuments(tx: Prisma.TransactionClient, userId: string): Promise<string[]> {
    const keys = (await tx.professionalDocument.findMany({ where: { userId }, select: { key: true } })).map((d) => d.key);
    await addPendingFileDeletions(tx, FileBucket.PRIVATE, keys);
    return keys;
  }

  /** After the commit that recorded them. Never throws: the daily job deletes what is left. */
  private async deleteObjects(keys: readonly string[]): Promise<void> {
    await Promise.all(keys.map((key) => this.fileDeletions.deleteNow(key, FileBucket.PRIVATE)));
  }

  private async assertEditableExists(userId: string): Promise<void> {
    const row = await this.prisma.professionalProfile.findUnique({ where: { userId }, select: { status: true } });
    if (!row || !(SUBMITTABLE as readonly string[]).includes(row.status)) throw this.locked(!!row);
  }

  /**
   * Locks the profile row: concurrent uploads count one after the other and a decision taken meanwhile is seen. Documents
   * change while the profile is not APPROVED (pending, or rejected / revoked before re-applying).
   */
  private async lockEditable(tx: Prisma.TransactionClient, userId: string): Promise<void> {
    const [row] = await tx.$queryRaw<{ status: ProfessionalStatus }[]>`
      SELECT status FROM professional_profiles WHERE user_id = ${userId} FOR UPDATE`;
    if (!row || !(SUBMITTABLE as readonly string[]).includes(row.status)) throw this.locked(!!row);
  }

  private locked(exists: boolean) {
    return exists
      ? new ConflictException({ code: 'PROFESSIONAL_DOCUMENTS_LOCKED', message: 'A verified profile has no documents to change.' })
      : new NotFoundException({ code: 'NOT_FOUND', message: 'Apply first, then attach documents.' });
  }
}
