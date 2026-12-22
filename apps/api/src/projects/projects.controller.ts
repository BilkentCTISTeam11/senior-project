import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiDefaultResponse,
  ApiForbiddenResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { type AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Public } from '../common/decorators/public.decorator';
import { CustomerOnly } from '../common/decorators/roles.decorator';
import { ApiErrorDto } from '../common/dto/api-error.response';
import {
  ClientInputDto,
  ClientResponse,
  CreateProjectDto,
  CreateProjectShareDto,
  ListProjectsQuery,
  ProjectDetailResponse,
  ProjectShareCreatedResponse,
  ProjectShareResponse,
  ProjectSummaryResponse,
  PublicProjectResponse,
  UpdateClientDto,
  UpdateProjectDto,
} from './projects.dto';
import { ProjectsService } from './projects.service';

/**
 * PRO-V1-2 (docs/tasks/pro/PRO-V1-2-client-projects.md): an interior designer's clients. END_USER only (no new Role);
 * owner only: a foreign or unknown id answers 404.
 */
@ApiTags('projects')
@ApiBearerAuth()
@ApiDefaultResponse({ type: ApiErrorDto })
@CustomerOnly()
@Controller('clients')
export class ClientsController {
  constructor(private readonly projects: ProjectsService) {}

  @Get()
  @ApiOperation({ summary: 'My clients, by name, each with its project count' })
  @ApiOkResponse({ type: ClientResponse, isArray: true })
  list(@CurrentUser() user: AuthUser) {
    return this.projects.listClients(user.id);
  }

  @Post()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiOperation({ summary: 'Add a client (Pro tools: 403 FEATURE_NOT_IN_PLAN; at most 200: 409 CLIENT_LIMIT)' })
  @ApiCreatedResponse({ type: ClientResponse })
  @ApiForbiddenResponse({ type: ApiErrorDto, description: 'FEATURE_NOT_IN_PLAN (action client.create)' })
  create(@CurrentUser() user: AuthUser, @Body() dto: ClientInputDto) {
    return this.projects.createClient(user.id, dto);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Edit a client (an empty optional field clears it)' })
  @ApiOkResponse({ type: ClientResponse })
  update(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateClientDto) {
    return this.projects.updateClient(user.id, id, dto);
  }

  @Delete(':id')
  @HttpCode(204)
  @ApiOperation({ summary: 'Delete a client that has no project (409 CLIENT_IN_USE)' })
  @ApiNoContentResponse()
  @ApiConflictResponse({ type: ApiErrorDto, description: 'CLIENT_IN_USE' })
  async remove(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string): Promise<void> {
    await this.projects.removeClient(user.id, id);
  }
}

@ApiTags('projects')
@ApiDefaultResponse({ type: ApiErrorDto })
@Controller()
export class ProjectsController {
  constructor(private readonly projects: ProjectsService) {}

  @ApiBearerAuth()
  @CustomerOnly()
  @Get('projects')
  @ApiOperation({ summary: 'My client projects, newest change first; optional status filter' })
  @ApiOkResponse({ type: ProjectSummaryResponse, isArray: true })
  list(@CurrentUser() user: AuthUser, @Query() query: ListProjectsQuery) {
    return this.projects.list(user.id, query.status);
  }

  @ApiBearerAuth()
  @CustomerOnly()
  @Post('projects')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiOperation({
    summary: 'Open a project for an existing client (`clientId`), a new one (`client`) or none (Pro tools: 403 FEATURE_NOT_IN_PLAN; at most 100: 409 PROJECT_LIMIT)',
  })
  @ApiCreatedResponse({ type: ProjectDetailResponse })
  @ApiForbiddenResponse({ type: ApiErrorDto, description: 'FEATURE_NOT_IN_PLAN (action project.create)' })
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateProjectDto) {
    return this.projects.create(user.id, dto);
  }

  @ApiBearerAuth()
  @CustomerOnly()
  @Get('projects/:id')
  @ApiOperation({ summary: 'Project with its client and linked live homes, each with its design sets and standalone designs' })
  @ApiOkResponse({ type: ProjectDetailResponse })
  @ApiNotFoundResponse({ type: ApiErrorDto, description: 'NOT_FOUND: unknown or another user’s project' })
  get(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.projects.get(user.id, id);
  }

  @ApiBearerAuth()
  @CustomerOnly()
  @Patch('projects/:id')
  @ApiOperation({ summary: 'Rename, set status or note, or change the client (null unlinks it)' })
  @ApiOkResponse({ type: ProjectDetailResponse })
  update(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateProjectDto) {
    return this.projects.update(user.id, id, dto);
  }

  @ApiBearerAuth()
  @CustomerOnly()
  @Delete('projects/:id')
  @HttpCode(204)
  @ApiOperation({ summary: 'Delete the project, its home links and share links; homes and designs are kept' })
  @ApiNoContentResponse()
  async remove(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string): Promise<void> {
    await this.projects.remove(user.id, id);
  }

  @ApiBearerAuth()
  @CustomerOnly()
  @Put('projects/:id/homes/:homeId')
  @ApiOperation({ summary: 'Link one of my homes (idempotent; a home is in at most one project, at most 10 homes per project)' })
  @ApiOkResponse({ type: ProjectDetailResponse })
  @ApiConflictResponse({ type: ApiErrorDto, description: 'HOME_IN_OTHER_PROJECT, PROJECT_HOME_LIMIT' })
  linkHome(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('homeId', ParseUUIDPipe) homeId: string,
  ) {
    return this.projects.linkHome(user.id, id, homeId);
  }

  @ApiBearerAuth()
  @CustomerOnly()
  @Delete('projects/:id/homes/:homeId')
  @ApiOperation({ summary: 'Unlink a home (idempotent); the home and its designs are kept' })
  @ApiOkResponse({ type: ProjectDetailResponse })
  unlinkHome(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('homeId', ParseUUIDPipe) homeId: string,
  ) {
    return this.projects.unlinkHome(user.id, id, homeId);
  }

  @ApiBearerAuth()
  @CustomerOnly()
  @Post('projects/:id/shares')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @ApiOperation({ summary: 'Create a read-only link for the client (at most 5 active: 409 SHARE_LIMIT); the token is shown once' })
  @ApiCreatedResponse({ type: ProjectShareCreatedResponse })
  createShare(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CreateProjectShareDto) {
    return this.projects.createShare(user.id, id, dto.expiresInDays);
  }

  @ApiBearerAuth()
  @CustomerOnly()
  @Get('projects/:id/shares')
  @ApiOperation({ summary: 'Share link metadata, newest first (no tokens)' })
  @ApiOkResponse({ type: ProjectShareResponse, isArray: true })
  listShares(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.projects.listShares(user.id, id);
  }

  @ApiBearerAuth()
  @CustomerOnly()
  @Delete('project-shares/:id')
  @HttpCode(204)
  @ApiOperation({ summary: 'Revoke a project share link (owner only; idempotent)' })
  @ApiNoContentResponse()
  async revokeShare(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string): Promise<void> {
    await this.projects.revokeShare(user.id, id);
  }

  @Public()
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Get('public/project-shares/:token')
  @ApiOperation({ summary: 'The client’s read-only project view without a session; invalid, revoked or expired links return 404' })
  @ApiOkResponse({ type: PublicProjectResponse })
  publicShare(@Param('token') token: string) {
    return this.projects.publicShare(token);
  }
}
