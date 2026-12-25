import { Controller, ForbiddenException, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuditService } from '../audit/audit.service';
import { type AuthUser } from '../auth/auth.types';
import { AuthEventsService, sessionsOff } from '../auth/events/auth-events.service';
import { closeAllSessions } from '../auth/events/close-sessions';
import { SessionListResponse, SessionsClosedResponse } from '../auth/events/sessions.controller';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { Role } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { type AdminArea, AdminAreas } from './admin-access';
import { StepUp } from '../auth/step-up/step-up.guard';

/** The console area an admin needs to see or close another account's sessions: customers, vendors, or the admin team. */
const AREA_FOR: Record<Role, AdminArea> = { [Role.END_USER]: 'users', [Role.VENDOR_USER]: 'vendors', [Role.ADMIN]: 'admins' };

/**
 * M3 (docs/architecture/mobile-admin-vendor-access.md O6): "close all sessions" for a member, from the admin console. Customers
 * need the `users` area, vendor accounts `vendors`, admin accounts `admins` (super admins, and never on the phone, MD1). Every
 * close is written to the admin audit log in the same transaction. 404 SESSIONS_OFF while AUTH_EVENTS=off.
 */
@ApiTags('admin')
@ApiBearerAuth()
@Roles(Role.ADMIN)
@AdminAreas('users', 'vendors', 'admins')
@Controller('admin/accounts/:id/sessions')
export class AdminAccountSessionsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly events: AuthEventsService,
    private readonly audit: AuditService,
  ) {}

  private async target(id: string, admin: AuthUser) {
    if (!this.events.enabled) throw sessionsOff();
    const user = await this.prisma.user.findUnique({ where: { id }, select: { id: true, name: true, role: true, deletedAt: true } });
    if (!user || user.deletedAt) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Account not found.' });
    if (!admin.adminAreas?.includes(AREA_FOR[user.role])) {
      throw new ForbiddenException({ code: 'ADMIN_AREA_FORBIDDEN', message: 'Your admin role does not cover this.' });
    }
    return user;
  }

  @Get()
  @ApiOperation({ summary: "M3: a member's open sessions" })
  @ApiOkResponse({ type: SessionListResponse })
  async list(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() admin: AuthUser): Promise<SessionListResponse> {
    await this.target(id, admin);
    return { sessions: await this.events.list(id) };
  }

  @HttpCode(200)
  @Post('close')
  @StepUp('admin.account.sessions_close')
  @ApiOperation({ summary: "M3: close every session of a member (audited `account.sessions_close`); access tokens stop at once" })
  @ApiOkResponse({ type: SessionsClosedResponse })
  async closeAll(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() admin: AuthUser): Promise<SessionsClosedResponse> {
    const user = await this.target(id, admin);
    const closed = await this.prisma.$transaction(async (tx) => {
      const count = await closeAllSessions(tx, id);
      await this.audit.record(
        { actorId: admin.id, action: 'account.sessions_close', targetType: 'user', targetId: id, targetLabel: user.name, metadata: { sessionsClosed: count } },
        tx,
      );
      return count;
    });
    void this.events.record({ userId: id, type: 'SESSION_CLOSED', reason: 'admin', actorId: admin.id });
    return { closed };
  }
}
