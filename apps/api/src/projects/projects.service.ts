import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { AppConfigService } from '../config/app-config.service';
import { EntitlementsService } from '../entitlements/entitlements.service';
import { FileBucket, InquiryStatus, type Prisma, ProjectStatus, SampleOutcome } from '../generated/prisma/client';
import { LIVE_SPACE } from '../homes/homes.service';
import { MailService } from '../mail/mail.service';
import { PrismaService } from '../prisma/prisma.service';
import { hashToken, newToken } from '../sharing/sharing.views';
import { addPendingFileDeletions } from './pending-file-deletions';
import { PendingFileDeletionsService } from './pending-file-deletions.service';
import { presentationPrefix, PresentationViews } from './presentation.views';
import { announceSampleClose, closeSampleParts, sendSampleNotices } from './sample-requests.close';
import type {
  ClientInputDto,
  ClientResponse,
  CreateProjectDto,
  ProjectClientResponse,
  ProjectDetailResponse,
  ProjectHomeResponse,
  ProjectShareCreatedResponse,
  ProjectShareResponse,
  ProjectSummaryResponse,
  PublicProjectResponse,
  UpdateClientDto,
  UpdateProjectDto,
} from './projects.dto';

/** A11: abuse guards, not plan quotas. */
export const MAX_PROJECTS = 100;
export const MAX_CLIENTS = 200;
/** A3: homes per project. */
export const MAX_PROJECT_HOMES = 10;
/** A9: active read-only links per project. */
export const MAX_PROJECT_SHARES = 5;

const DAY = 24 * 60 * 60 * 1000;

type Tx = Prisma.TransactionClient;

const notFound = (what: string) => new NotFoundException({ code: 'NOT_FOUND', message: `${what} not found.` });

/** A live home: not deleted and with at least one live space (the rule of `HomesService.list`). */
const LIVE_HOME = { deletedAt: null, spaces: { some: LIVE_SPACE } } as const;

const CLIENT_SELECT = { id: true, name: true, email: true, phone: true, note: true } as const;

const clientView = (c: ProjectClientResponse | null): ProjectClientResponse | null =>
  c && { id: c.id, name: c.name, email: c.email, phone: c.phone, note: c.note };

/** The home row the detail and the public view read: counts, the primary room, live sets and live designs. */
const HOME_INCLUDE = {
  _count: { select: { levels: true, spaces: { where: LIVE_SPACE } } },
  spaces: {
    where: LIVE_SPACE,
    select: { createdAt: true, level: { select: { sortOrder: true } }, room: { select: { id: true, name: true } } },
  },
  homeDesigns: {
    where: { deletedAt: null },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: {
      id: true,
      name: true,
      updatedAt: true,
      designs: {
        where: { deletedAt: null, room: { deletedAt: null } },
        orderBy: { updatedAt: 'desc' },
        select: { thumbnailUrl: true },
      },
    },
  },
  designs: {
    where: { deletedAt: null, homeDesignId: null, room: { deletedAt: null } },
    orderBy: { updatedAt: 'desc' },
    select: { id: true, name: true, roomId: true, thumbnailUrl: true, updatedAt: true, room: { select: { name: true } } },
  },
} satisfies Prisma.HomeInclude;

type HomeRow = Prisma.HomeGetPayload<{ include: typeof HOME_INCLUDE }>;

function homeView(h: HomeRow, linkedAt: Date): ProjectHomeResponse {
  const primary = [...h.spaces].sort(
    (a, b) => a.level.sortOrder - b.level.sortOrder || a.createdAt.getTime() - b.createdAt.getTime(),
  )[0];
  return {
    id: h.id,
    name: h.name ?? primary?.room.name ?? '',
    levelCount: h._count.levels,
    spaceCount: h._count.spaces,
    primaryRoomId: primary?.room.id ?? null,
    linkedAt: linkedAt.toISOString(),
    designSets: h.homeDesigns.map((s) => ({
      id: s.id,
      name: s.name,
      memberCount: s.designs.length,
      thumbnailUrl: s.designs.find((d) => d.thumbnailUrl)?.thumbnailUrl ?? null,
      updatedAt: s.updatedAt.toISOString(),
    })),
    designs: h.designs.map((d) => ({
      id: d.id,
      name: d.name,
      roomId: d.roomId,
      roomName: d.room.name,
      thumbnailUrl: d.thumbnailUrl,
      updatedAt: d.updatedAt.toISOString(),
    })),
  };
}

/**
 * PRO-V1-2 (docs/tasks/pro/PRO-V1-2-client-projects.md): clients and client projects of an interior designer.
 *
 * A project is a grouping layer over the owner's existing homes (A1): it links homes, and their design sets and standalone
 * designs are derived (A2). Owner only: every read and write is scoped by `userId`, and a foreign or unknown id (project,
 * client, home, share) answers 404 alike (A8). Creating a project or a client needs the plan's Pro tools (A7).
 *
 * LOCK ORDER: project row FOR NO KEY UPDATE, then the home row FOR SHARE. Reads take no locks.
 */
@Injectable()
export class ProjectsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly entitlements: EntitlementsService,
    private readonly config: AppConfigService,
    private readonly presentations: PresentationViews,
    private readonly mail: MailService,
    private readonly fileDeletions: PendingFileDeletionsService,
  ) {}

  // ───────────────────────── clients ─────────────────────────

  async listClients(userId: string): Promise<ClientResponse[]> {
    const rows = await this.prisma.client.findMany({
      where: { userId },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
      include: { _count: { select: { projects: true } } },
    });
    return rows.map((c) => ({
      ...clientView(c)!,
      projectCount: c._count.projects,
      createdAt: c.createdAt.toISOString(),
      updatedAt: c.updatedAt.toISOString(),
    }));
  }

  async createClient(userId: string, input: ClientInputDto): Promise<ClientResponse> {
    await this.entitlements.assertUser(userId, 'client.create');
    const client = await this.prisma.$transaction((tx) => this.insertClient(tx, userId, input));
    return { ...clientView(client)!, projectCount: 0, createdAt: client.createdAt.toISOString(), updatedAt: client.updatedAt.toISOString() };
  }

  async updateClient(userId: string, id: string, input: UpdateClientDto): Promise<ClientResponse> {
    if (input.name === undefined && input.email === undefined && input.phone === undefined && input.note === undefined)
      throw new BadRequestException({ code: 'VALIDATION_FAILED', message: 'Nothing to change.' });
    const { count } = await this.prisma.client.updateMany({
      where: { id, userId },
      data: { name: input.name, email: input.email, phone: input.phone, note: input.note },
    });
    if (count === 0) throw notFound('Client');
    const c = await this.prisma.client.findUniqueOrThrow({ where: { id }, include: { _count: { select: { projects: true } } } });
    return { ...clientView(c)!, projectCount: c._count.projects, createdAt: c.createdAt.toISOString(), updatedAt: c.updatedAt.toISOString() };
  }

  async removeClient(userId: string, id: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM clients WHERE id = ${id} AND user_id = ${userId} FOR UPDATE`;
      if (locked.length === 0) throw notFound('Client');
      const used = await tx.project.count({ where: { clientId: id, userId } });
      if (used > 0)
        throw new ConflictException({ code: 'CLIENT_IN_USE', message: 'This client still has projects.', projectCount: used });
      await tx.client.delete({ where: { id } });
    });
  }

  private async insertClient(tx: Tx, userId: string, input: ClientInputDto) {
    if ((await tx.client.count({ where: { userId } })) >= MAX_CLIENTS)
      throw new ConflictException({ code: 'CLIENT_LIMIT', message: `At most ${MAX_CLIENTS} clients.` });
    return tx.client.create({
      data: { userId, name: input.name, email: input.email ?? null, phone: input.phone ?? null, note: input.note ?? null },
      select: { ...CLIENT_SELECT, createdAt: true, updatedAt: true },
    });
  }

  // ───────────────────────── projects: reads ─────────────────────────

  async list(userId: string, status?: ProjectStatus): Promise<ProjectSummaryResponse[]> {
    const rows = await this.prisma.project.findMany({
      where: { userId, ...(status ? { status } : {}) },
      orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
      include: {
        client: { select: CLIENT_SELECT },
        _count: { select: { homes: { where: { home: LIVE_HOME } } } },
      },
    });
    const unseen = await this.presentations.unseenProjectIds(userId);
    return rows.map((p) => ({
      id: p.id,
      name: p.name,
      status: p.status,
      note: p.note,
      client: clientView(p.client),
      homeCount: p._count.homes,
      presentationUnseen: unseen.has(p.id),
      createdAt: p.createdAt.toISOString(),
      updatedAt: p.updatedAt.toISOString(),
    }));
  }

  async get(userId: string, id: string, db: Tx = this.prisma): Promise<ProjectDetailResponse> {
    const p = await db.project.findFirst({
      where: { id, userId },
      include: {
        client: { select: CLIENT_SELECT },
        // A deleted home stays linked (its row is soft-deleted) but is not shown; the user's own homes only.
        homes: {
          where: { home: { ...LIVE_HOME, userId } },
          orderBy: [{ createdAt: 'asc' }, { homeId: 'asc' }],
          include: { home: { include: HOME_INCLUDE } },
        },
      },
    });
    if (!p) throw notFound('Project');
    const homes = p.homes.map((link) => homeView(link.home, link.createdAt));
    const unseen = await this.presentations.unseenProjectIds(userId, id);
    return {
      id: p.id,
      name: p.name,
      status: p.status,
      note: p.note,
      client: clientView(p.client),
      homeCount: homes.length,
      presentationUnseen: unseen.has(id),
      homes,
      features: {
        externalProducts: this.config.get('EXTERNAL_PRODUCTS_ENABLED'),
        sampleRequests: this.config.get('SAMPLE_REQUESTS_ENABLED'),
        projectRenders: this.config.get('PROJECT_RENDERS_ENABLED'),
        savedCameras: this.config.get('SAVED_CAMERAS_ENABLED'),
        moodboard: this.config.get('MOODBOARD_ENABLED'),
      },
      createdAt: p.createdAt.toISOString(),
      updatedAt: p.updatedAt.toISOString(),
    };
  }

  // ───────────────────────── projects: writes ─────────────────────────

  async create(userId: string, dto: CreateProjectDto): Promise<ProjectDetailResponse> {
    if (dto.clientId && dto.client)
      throw new BadRequestException({ code: 'VALIDATION_FAILED', message: 'Give clientId or client, not both.' });
    await this.entitlements.assertUser(userId, 'project.create'); // the same Pro gate covers an inline client
    return this.prisma.$transaction(async (tx) => {
      if ((await tx.project.count({ where: { userId } })) >= MAX_PROJECTS)
        throw new ConflictException({ code: 'PROJECT_LIMIT', message: `At most ${MAX_PROJECTS} projects.` });
      let clientId: string | null = null;
      if (dto.clientId) {
        await this.lockClient(tx, userId, dto.clientId);
        clientId = dto.clientId;
      } else if (dto.client) {
        clientId = (await this.insertClient(tx, userId, dto.client)).id;
      }
      const project = await tx.project.create({
        data: { userId, clientId, name: dto.name, status: dto.status ?? ProjectStatus.ACTIVE, note: dto.note ?? null },
        select: { id: true },
      });
      return this.get(userId, project.id, tx);
    });
  }

  async update(userId: string, id: string, dto: UpdateProjectDto): Promise<ProjectDetailResponse> {
    if (dto.name === undefined && dto.status === undefined && dto.note === undefined && dto.clientId === undefined)
      throw new BadRequestException({ code: 'VALIDATION_FAILED', message: 'Nothing to change.' });
    return this.prisma.$transaction(async (tx) => {
      await this.lockProject(tx, userId, id);
      if (dto.clientId) await this.lockClient(tx, userId, dto.clientId);
      await tx.project.update({
        where: { id },
        data: { name: dto.name, status: dto.status, note: dto.note, clientId: dto.clientId },
      });
      return this.get(userId, id, tx);
    });
  }

  /** A10: the project, its home links and share links; homes and designs are not touched. PRO-V1-5 D10: presentations (and PRO-V1-8 external products) cascade. Their folder is recorded with them and
   * cleared at once, best effort; the record stays for the daily job, which also finds a file that lands meanwhile (PRO-PENDING-FILE-DELETIONS).
   * PRO-V1-25: its open sample requests are cancelled first, in the same transaction and under the same project lock a send takes, so no
   * open request (and no delivery address) is left without a project. The request rows stay without one. */
  async remove(userId: string, id: string): Promise<void> {
    const notices = await this.prisma.$transaction(
      async (tx) => {
        await this.lockProject(tx, userId, id);
        const closed = await closeSampleParts(tx, { request: { projectId: id } }, SampleOutcome.CANCELLED);
        const told = await announceSampleClose(tx, closed, SampleOutcome.CANCELLED, userId);
        await tx.project.delete({ where: { id } });
        await addPendingFileDeletions(tx, FileBucket.PUBLIC, [presentationPrefix(userId, id)]);
        return told;
      },
      { timeout: 30_000 },
    );
    void sendSampleNotices(this.mail, notices);
    await this.presentations.deleteFiles(userId, id);
  }

  /** A3: link one of my live homes; idempotent for the same project, 409 when it is in another project. */
  async linkHome(userId: string, id: string, homeId: string): Promise<ProjectDetailResponse> {
    return this.prisma.$transaction(async (tx) => {
      await this.lockProject(tx, userId, id);
      const home = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM homes WHERE id = ${homeId} AND user_id = ${userId} AND deleted_at IS NULL FOR SHARE`;
      if (home.length === 0 || (await tx.homeSpace.count({ where: { homeId, ...LIVE_SPACE } })) === 0) throw notFound('Home');
      const existing = await tx.projectHome.findUnique({ where: { homeId }, include: { project: { select: { id: true, name: true } } } });
      if (existing?.projectId === id) return this.get(userId, id, tx);
      if (existing)
        throw new ConflictException({
          code: 'HOME_IN_OTHER_PROJECT',
          message: 'This home is linked to another project.',
          projectId: existing.project.id,
          projectName: existing.project.name, // B4: include name for the error message
        });
      const linked = await tx.projectHome.count({ where: { projectId: id, home: LIVE_HOME } });
      if (linked >= MAX_PROJECT_HOMES)
        throw new ConflictException({ code: 'PROJECT_HOME_LIMIT', message: `At most ${MAX_PROJECT_HOMES} homes per project.` });
      try {
        await tx.projectHome.create({ data: { projectId: id, homeId } });
      } catch (err) {
        // Two projects linking the same home at once: the unique home_id index decides; the loser gets the same 409.
        if ((err as { code?: string }).code === 'P2002') {
          const winner = await tx.projectHome.findUnique({ where: { homeId }, include: { project: { select: { id: true, name: true } } } });
          throw new ConflictException({
            code: 'HOME_IN_OTHER_PROJECT',
            message: 'This home is linked to another project.',
            projectId: winner?.project.id,
            projectName: winner?.project.name, // B4: include name for the error message
          });
        }
        throw err;
      }
      await tx.project.update({ where: { id }, data: { updatedAt: new Date() } });
      return this.get(userId, id, tx);
    });
  }

  async unlinkHome(userId: string, id: string, homeId: string): Promise<ProjectDetailResponse> {
    return this.prisma.$transaction(async (tx) => {
      await this.lockProject(tx, userId, id);
      const { count } = await tx.projectHome.deleteMany({ where: { projectId: id, homeId } });
      if (count > 0) await tx.project.update({ where: { id }, data: { updatedAt: new Date() } });
      return this.get(userId, id, tx);
    });
  }

  /** The client row FOR KEY SHARE: a concurrent client delete (FOR UPDATE) waits for this write, then sees the project (409). */
  private async lockClient(tx: Tx, userId: string, id: string): Promise<void> {
    const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM clients WHERE id = ${id} AND user_id = ${userId} FOR KEY SHARE`;
    if (rows.length === 0) throw notFound('Client');
  }

  private async lockProject(tx: Tx, userId: string, id: string): Promise<void> {
    const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM projects WHERE id = ${id} AND user_id = ${userId} FOR NO KEY UPDATE`;
    if (rows.length === 0) throw notFound('Project');
  }

  // ───────────────────────── share links (A9) ─────────────────────────

  async createShare(userId: string, id: string, expiresInDays?: number): Promise<ProjectShareCreatedResponse> {
    return this.prisma.$transaction(async (tx) => {
      await this.lockProject(tx, userId, id);
      const now = new Date();
      const active = await tx.projectShare.count({
        where: { projectId: id, revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
      });
      if (active >= MAX_PROJECT_SHARES)
        throw new ConflictException({ code: 'SHARE_LIMIT', message: `This project already has ${MAX_PROJECT_SHARES} active links.` });
      const token = newToken();
      const share = await tx.projectShare.create({
        data: {
          projectId: id,
          createdById: userId,
          tokenHash: hashToken(token),
          tokenHint: token.slice(-4), // B1: last 4 chars for row distinction
          createdAt: now,
          expiresAt: expiresInDays === undefined ? null : new Date(now.getTime() + expiresInDays * DAY),
        },
      });
      return {
        id: share.id,
        token,
        tokenHint: token.slice(-4), // B1: last 4 chars for row distinction
        url: `${this.config.webUrl.replace(/\/$/, '')}/share/project/${token}`,
        createdAt: share.createdAt.toISOString(),
        expiresAt: share.expiresAt?.toISOString() ?? null,
      };
    });
  }

  async listShares(userId: string, id: string): Promise<ProjectShareResponse[]> {
    const project = await this.prisma.project.findFirst({ where: { id, userId }, select: { id: true } });
    if (!project) throw notFound('Project');
    const rows = await this.prisma.projectShare.findMany({ where: { projectId: id }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] });
    const now = new Date();
    return rows.map((s) => ({
      id: s.id,
      tokenHint: s.tokenHint, // B1: last 4 chars for row distinction
      createdAt: s.createdAt.toISOString(),
      expiresAt: s.expiresAt?.toISOString() ?? null,
      revokedAt: s.revokedAt?.toISOString() ?? null,
      active: s.revokedAt === null && (s.expiresAt === null || s.expiresAt > now),
    }));
  }

  /** Owner only; idempotent (a revoked link stays revoked at its first time). */
  async revokeShare(userId: string, shareId: string): Promise<void> {
    const share = await this.prisma.projectShare.findFirst({ where: { id: shareId, project: { userId } }, select: { id: true } });
    if (!share) throw notFound('Share');
    await this.prisma.projectShare.updateMany({ where: { id: shareId, revokedAt: null }, data: { revokedAt: new Date() } });
  }

  /**
   * A live link: valid format, not revoked, not expired, owner not deleted. Invalid, revoked or expired → 404 alike. PRO-V1-5: the
   * client's answers go through the same check.
   */
  async resolveShare(token: string): Promise<{ shareId: string; projectId: string; userId: string; designerName: string }> {
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw notFound('Share'); // the format of `newToken` (sharing.views)
    const now = new Date();
    const share = await this.prisma.projectShare.findFirst({
      where: { tokenHash: hashToken(token), revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
      select: { id: true, project: { select: { id: true, userId: true, user: { select: { name: true, deletedAt: true } } } } },
    });
    // A deleted account's links die with it (the content step deletes them; this guards the window before it runs).
    if (!share || share.project.user.deletedAt) throw notFound('Share');
    return { shareId: share.id, projectId: share.project.id, userId: share.project.userId, designerName: share.project.user.name };
  }

  /** The client's read-only view (A9): no ids, no client contact data. PRO-V1-5 D6: with the latest presentation. */
  async publicShare(token: string): Promise<PublicProjectResponse> {
    const share = await this.resolveShare(token);
    const detail = await this.get(share.userId, share.projectId);
    return {
      name: detail.name,
      status: detail.status,
      designerName: share.designerName,
      updatedAt: detail.updatedAt,
      homes: detail.homes.map((h) => ({
        name: h.name,
        spaceCount: h.spaceCount,
        designSets: h.designSets.map((s) => ({ name: s.name, memberCount: s.memberCount, thumbnailUrl: s.thumbnailUrl })),
        designs: h.designs.map((d) => ({ name: d.name, roomName: d.roomName, thumbnailUrl: d.thumbnailUrl })),
      })),
      presentation: await this.presentations.publicLatest(share.projectId),
    };
  }

  // ───────────────────────── account deletion ─────────────────────────

  /** A5: client records and projects are hard-deleted in the content step (the User cascade only fires at the hard delete). */
  async purgeForAccount(tx: Tx, userId: string): Promise<void> {
    // PRO-V1-25: sample requests end without a message, and their rows go; the vendors' counter keeps its rows. The projects are locked
    // first, as a send does, so a send in flight is waited for and then found here.
    await tx.$queryRaw`SELECT id FROM projects WHERE user_id = ${userId} ORDER BY id FOR NO KEY UPDATE`;
    await closeSampleParts(tx, { request: { createdById: userId } }, SampleOutcome.CANCELLED);
    // Their conversations get what every conversation of the account gets, and are closed: nothing in them waits for the vendor.
    const ofSamples = { userId, samplePart: { isNot: null } };
    await tx.message.updateMany({ where: { senderId: userId, thread: ofSamples }, data: { body: '' } });
    await tx.inquiryThread.updateMany({ where: { ...ofSamples, restrictedAt: null }, data: { restrictedAt: new Date() } });
    await tx.inquiryThread.updateMany({ where: ofSamples, data: { status: InquiryStatus.CLOSED } });
    await tx.sampleRequest.deleteMany({ where: { createdById: userId } });
    // PRO-V1-5: presentations and their answers cascade with the projects; their files go through `purgePresentationFiles`.
    await tx.projectShare.deleteMany({ where: { OR: [{ createdById: userId }, { project: { userId } }] } });
    await tx.project.deleteMany({ where: { userId } }); // cascades project_homes
    await tx.client.deleteMany({ where: { userId } });
  }

  /** PRO-PENDING-FILE-DELETIONS: the step of the daily job that deletes recorded files. Never throws. */
  finishFileDeletions(now: Date): Promise<void> {
    return this.fileDeletions.finish(now);
  }

  /** PRO-V1-5 D10: the account's stored presentation files and PRO-V1-8 product photos, which share the folder (outside any transaction: it talks to storage). */
  purgePresentationFiles(userId: string): Promise<'done' | 'pending'> {
    return this.presentations.deleteFiles(userId);
  }
}
