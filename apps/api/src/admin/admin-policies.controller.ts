import { BadRequestException, Body, ConflictException, Controller, Get, NotFoundException, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsOptional, IsString, Length, Matches, ValidateNested } from 'class-validator';
import { AdminAreas } from './admin-access';
import { AuditService } from '../audit/audit.service';
import { type AuthUser } from '../auth/auth.types';
import { claimLost } from '../common/claim';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { PolicyVersionStatus, Role } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';

class PolicyRuleDto {
  @ApiProperty({ minLength: 1, maxLength: 60 })
  @IsString()
  @Length(1, 60)
  title!: string;

  @ApiProperty({ minLength: 1, maxLength: 200 })
  @IsString()
  @Length(1, 200)
  detail!: string;

  @ApiProperty()
  @IsBoolean()
  required!: boolean;
}

class VersionBodyDto {
  @ApiProperty({ minLength: 3, maxLength: 400 })
  @IsString()
  @Length(3, 400)
  summary!: string;

  @ApiProperty({ type: [PolicyRuleDto] })
  @IsArray()
  @ArrayMaxSize(40)
  @ValidateNested({ each: true })
  @Type(() => PolicyRuleDto)
  rules!: PolicyRuleDto[];
}

class CreatePolicyDto extends VersionBodyDto {
  @ApiProperty({ pattern: '^[a-z0-9]+(-[a-z0-9]+)*$' })
  @Matches(/^[a-z0-9]+(-[a-z0-9]+)*$/)
  @Length(3, 60)
  key!: string;

  @ApiProperty({ minLength: 3, maxLength: 80 })
  @IsString()
  @Length(3, 80)
  title!: string;
}

class UpdateDraftDto {
  @ApiPropertyOptional({ minLength: 3, maxLength: 400 })
  @IsOptional()
  @IsString()
  @Length(3, 400)
  summary?: string;

  @ApiPropertyOptional({ type: [PolicyRuleDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(40)
  @ValidateNested({ each: true })
  @Type(() => PolicyRuleDto)
  rules?: PolicyRuleDto[];
}

/** "1.0" → "1.1"; the major number changes only by hand (not offered yet). */
const nextVersion = (latest: string | undefined) => {
  if (!latest) return '1.0';
  const [major, minor] = latest.split('.').map(Number);
  return `${major ?? 1}.${(minor ?? 0) + 1}`;
};

const versionOrder = (a: { version: string }, b: { version: string }) => {
  const [am, an] = a.version.split('.').map(Number);
  const [bm, bn] = b.version.split('.').map(Number);
  return (bm ?? 0) - (am ?? 0) || (bn ?? 0) - (an ?? 0);
};

/**
 * A17 Politikalar ve Kurallar [FR-ADM-04]: versioned policy sets. A change is written as a draft and published;
 * publishing archives the previous version in the same transaction. One ACTIVE and one DRAFT per policy is
 * enforced by partial unique indexes. The rules describe what the team checks; enforcement stays in the
 * features themselves (decision ?C).
 */
@ApiTags('admin')
@ApiBearerAuth()
@Roles(Role.ADMIN)
@AdminAreas('settings')
@Controller('admin/policies')
export class AdminPoliciesController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'Policies with their live version and open draft' })
  async list() {
    const policies = await this.prisma.policy.findMany({
      orderBy: { createdAt: 'asc' },
      include: { versions: { where: { status: { in: [PolicyVersionStatus.ACTIVE, PolicyVersionStatus.DRAFT] } } } },
    });
    return policies.map(({ versions, ...p }) => ({
      ...p,
      active: versions.find((v) => v.status === PolicyVersionStatus.ACTIVE) ?? null,
      draft: versions.find((v) => v.status === PolicyVersionStatus.DRAFT) ?? null,
    }));
  }

  @Get(':id')
  @ApiOperation({ summary: 'A policy with every version, newest first ("Değişiklik geçmişi")' })
  async detail(@Param('id', ParseUUIDPipe) id: string) {
    const policy = await this.prisma.policy.findUnique({ where: { id }, include: { versions: true } });
    if (!policy) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Policy not found.' });
    return { ...policy, versions: [...policy.versions].sort(versionOrder) };
  }

  @Post()
  @ApiOperation({ summary: 'A new policy with its first draft (v1.0)' })
  async create(@Body() dto: CreatePolicyDto, @CurrentUser() admin: AuthUser) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const policy = await tx.policy.create({ data: { key: dto.key, title: dto.title.trim() } });
        const draft = await tx.policyVersion.create({
          data: { policyId: policy.id, version: '1.0', summary: dto.summary.trim(), rules: dto.rules.map((r) => ({ ...r })), createdById: admin.id },
        });
        await this.audit.record({ actorId: admin.id, action: 'policy.create', targetType: 'policy', targetId: policy.id, targetLabel: policy.title }, tx);
        return { ...policy, draft };
      });
    } catch (err) {
      if ((err as { code?: string }).code === 'P2002') throw new ConflictException({ code: 'POLICY_KEY_TAKEN', message: 'Another policy uses this key.' });
      throw err;
    }
  }

  @Post(':id/versions')
  @ApiOperation({ summary: 'Start a draft from the live version (one open draft per policy)' })
  async newDraft(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() admin: AuthUser) {
    const policy = await this.prisma.policy.findUnique({ where: { id }, include: { versions: true } });
    if (!policy) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Policy not found.' });
    const base = policy.versions.find((v) => v.status === PolicyVersionStatus.ACTIVE) ?? [...policy.versions].sort(versionOrder)[0];
    try {
      return await this.prisma.$transaction(async (tx) => {
        const draft = await tx.policyVersion.create({
          data: {
            policyId: id,
            version: nextVersion([...policy.versions].sort(versionOrder)[0]?.version),
            summary: base?.summary ?? '',
            rules: (base?.rules as object) ?? [],
            createdById: admin.id,
          },
        });
        await this.audit.record({ actorId: admin.id, action: 'policy.draft', targetType: 'policy', targetId: id, targetLabel: policy.title, metadata: { version: draft.version } }, tx);
        return draft;
      });
    } catch (err) {
      if ((err as { code?: string }).code === 'P2002') throw new ConflictException({ code: 'POLICY_DRAFT_OPEN', message: 'This policy already has an open draft.' });
      throw err;
    }
  }

  @Patch('versions/:versionId')
  @ApiOperation({ summary: 'Edit a draft (published versions never change)' })
  async editDraft(@Param('versionId', ParseUUIDPipe) versionId: string, @Body() dto: UpdateDraftDto, @CurrentUser() admin: AuthUser) {
    if (!dto.summary && !dto.rules) throw new BadRequestException({ code: 'POLICY_EMPTY', message: 'Nothing to change.' });
    return this.prisma.$transaction(async (tx) => {
      const claimed = await tx.policyVersion.updateMany({
        where: { id: versionId, status: PolicyVersionStatus.DRAFT },
        data: { ...(dto.summary ? { summary: dto.summary.trim() } : {}), ...(dto.rules ? { rules: dto.rules.map((r) => ({ ...r })) } : {}) },
      });
      if (claimed.count === 0) {
        throw claimLost((await tx.policyVersion.count({ where: { id: versionId } })) > 0, { code: 'POLICY_NOT_DRAFT', message: 'Only a draft can be edited.' }, 'Version not found.');
      }
      const version = await tx.policyVersion.findUniqueOrThrow({ where: { id: versionId }, include: { policy: { select: { title: true } } } });
      await this.audit.record({ actorId: admin.id, action: 'policy.edit', targetType: 'policy', targetId: version.policyId, targetLabel: version.policy.title, metadata: { version: version.version } }, tx);
      const { policy: _policy, ...row } = version;
      return row;
    });
  }

  @Post('versions/:versionId/publish')
  @ApiOperation({ summary: 'Publish a draft: it becomes ACTIVE and the previous version is archived' })
  async publish(@Param('versionId', ParseUUIDPipe) versionId: string, @CurrentUser() admin: AuthUser) {
    return this.prisma.$transaction(async (tx) => {
      const draft = await tx.policyVersion.findUnique({ where: { id: versionId }, include: { policy: { select: { title: true } } } });
      if (!draft) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Version not found.' });
      const archived = await tx.policyVersion.updateMany({ where: { policyId: draft.policyId, status: PolicyVersionStatus.ACTIVE }, data: { status: PolicyVersionStatus.ARCHIVED } });
      const claimed = await tx.policyVersion.updateMany({
        where: { id: versionId, status: PolicyVersionStatus.DRAFT },
        data: { status: PolicyVersionStatus.ACTIVE, publishedAt: new Date(), publishedById: admin.id },
      });
      if (claimed.count === 0) throw new ConflictException({ code: 'POLICY_NOT_DRAFT', message: 'Only a draft can be published.' });
      await this.audit.record(
        { actorId: admin.id, action: 'policy.publish', targetType: 'policy', targetId: draft.policyId, targetLabel: draft.policy.title, metadata: { version: draft.version, archivedPrevious: archived.count > 0 } },
        tx,
      );
      return tx.policyVersion.findUniqueOrThrow({ where: { id: versionId } });
    });
  }
}
