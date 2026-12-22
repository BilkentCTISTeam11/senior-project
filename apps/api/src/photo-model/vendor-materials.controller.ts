import { Controller, Get, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import { Roles } from '../common/decorators/roles.decorator';
import { VendorScoped } from '../tenancy/tenant.guard';
import { Role, type Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import { LIBRARY_CLASSES } from './library-material';

const PAGE_MAX = 60;
class MaterialsQuery {
  @ApiPropertyOptional({ enum: LIBRARY_CLASSES }) @IsOptional() @IsIn([...LIBRARY_CLASSES]) class?: string;
  @ApiPropertyOptional({ description: 'Part of a name, or a tag' }) @IsOptional() @IsString() @MaxLength(60) q?: string;
  @ApiPropertyOptional({ type: 'integer', default: 1 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(1000) page?: number;
}
class MaterialResponse {
  @ApiProperty() slug!: string;
  @ApiProperty({ type: 'integer' }) revision!: number;
  @ApiProperty({ enum: LIBRARY_CLASSES }) class!: string;
  @ApiProperty() family!: string;
  @ApiProperty() nameTr!: string;
  @ApiProperty() nameEn!: string;
  @ApiProperty({ type: [String] }) tags!: string[];
  @ApiProperty() repeatWidthMm!: number;
  @ApiProperty() repeatHeightMm!: number;
  @ApiProperty({ description: 'The size is our estimate, not the source\'s' }) scaleEstimated!: boolean;
  @ApiProperty({ type: String, nullable: true }) thumbUrl!: string | null;
  @ApiProperty() author!: string;
  @ApiProperty({ description: 'CC0-1.0 or OWN' }) licence!: string;
}
class MaterialsResponse {
  @ApiProperty({ type: [MaterialResponse] }) items!: MaterialResponse[];
  @ApiProperty({ type: 'integer' }) total!: number;
  @ApiProperty({ type: 'integer' }) page!: number;
  @ApiProperty({ type: 'integer' }) pageSize!: number;
}

/** OC-36: what a Materials area reads: the library rows people may see (`visible`), reviewed or not. No screen uses it yet (D17 is open). */
@ApiTags('vendor')
@ApiBearerAuth()
@Roles(Role.VENDOR_USER)
@VendorScoped({ access: 'approved' })
@Controller('vendor/materials')
export class VendorMaterialsController {
  constructor(private readonly prisma: PrismaService, private readonly storage: StorageService) {}

  @Get()
  @ApiOperation({ summary: 'The material library, by class and name, a page at a time' })
  @ApiOkResponse({ type: MaterialsResponse })
  async list(@Query() query: MaterialsQuery): Promise<MaterialsResponse> {
    const q = query.q?.trim(), page = query.page ?? 1;
    const where: Prisma.LibraryMaterialWhereInput = {
      visible: true, ...(query.class ? { class: query.class } : {}),
      ...(q ? { OR: [{ nameTr: { contains: q, mode: 'insensitive' } }, { nameEn: { contains: q, mode: 'insensitive' } }, { tags: { has: q.toLowerCase() } }] } : {}),
    };
    const [total, rows] = await Promise.all([
      this.prisma.libraryMaterial.count({ where }),
      // Reviewed rows first; the slug makes the order total.
      this.prisma.libraryMaterial.findMany({ where, orderBy: [{ level: 'desc' }, { slug: 'asc' }, { revision: 'desc' }], skip: (page - 1) * PAGE_MAX, take: PAGE_MAX }),
    ]);
    return {
      total, page, pageSize: PAGE_MAX,
      items: rows.map((row) => ({
        slug: row.slug, revision: row.revision, class: row.class, family: row.family, nameTr: row.nameTr, nameEn: row.nameEn, tags: row.tags, repeatWidthMm: row.repeatWidthMm, repeatHeightMm: row.repeatHeightMm,
        scaleEstimated: row.scaleEstimated, thumbUrl: row.thumbKey ? this.storage.publicUrlFor(row.thumbKey) : null, author: row.author, licence: row.licenceId,
      })),
    };
  }
}
