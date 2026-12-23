import { Controller, Get, Query, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiProduces, ApiProperty, ApiTags } from '@nestjs/swagger';
import { type Response } from 'express';
import { CSV_BOM, csvLine } from '../common/csv-write';
import { Roles } from '../common/decorators/roles.decorator';
import { PageMetaDto, PageQueryDto, pageArgs, paged } from '../common/pagination';
import { Prisma, Role } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { looksPersonal } from '../projects/supplier-name';
import { AdminAreas, NotOnPhone } from './admin-access';

/** PRO-V1-8 D7: a supplier used in fewer projects is only counted, never named. The same holds for its link site. */
export const MIN_REPORT_PROJECTS = 2;

class ExternalSupplierDto {
  @ApiProperty({ description: 'The spelling used in most projects' }) supplierName!: string;
  @ApiProperty({ type: String, nullable: true, description: 'The link site used in most of the supplier’s projects; null below `minProjects` projects or when it reads as a phone number' }) host!: string | null;
  @ApiProperty({ description: 'Projects with at least one product of this supplier' }) projectCount!: number;
}

class ExternalSuppliersResponse extends PageMetaDto {
  @ApiProperty({ type: ExternalSupplierDto, isArray: true }) items!: ExternalSupplierDto[];
  @ApiProperty({ description: 'A supplier is listed from this many projects on' }) minProjects!: number;
  @ApiProperty({ description: 'Suppliers below that number (no names)' }) hiddenSuppliers!: number;
}

/**
 * PRO-V1-8 (docs/tasks/pro/PRO-V1-8-external-products.md section 8): the off-platform suppliers designers use most, as a vendor
 * invitation list. It reads supplier names, link sites and project counts only: no designer, client, project, product or full link.
 */
@ApiTags('admin')
@ApiBearerAuth()
@Roles(Role.ADMIN)
@AdminAreas('vendors')
@Controller('admin/external-suppliers')
export class AdminExternalSuppliersController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  @ApiOperation({ summary: 'Off-platform suppliers by number of projects, most used first' })
  @ApiOkResponse({ type: ExternalSuppliersResponse })
  async list(@Query() query: PageQueryDto): Promise<ExternalSuppliersResponse> {
    const { take, skip } = pageArgs(query);
    const [items, counts] = await Promise.all([this.suppliers(Prisma.sql`LIMIT ${take} OFFSET ${skip}`), this.counts()]);
    return { ...paged(items, counts.listed, query), minProjects: MIN_REPORT_PROJECTS, hiddenSuppliers: counts.hidden };
  }

  @Get('export.csv')
  @NotOnPhone()
  @ApiOperation({ summary: 'The whole list as CSV' })
  @ApiProduces('text/csv')
  async export(@Res() res: Response): Promise<void> {
    const rows = await this.suppliers();
    res.setHeader('content-type', 'text/csv; charset=utf-8');
    res.setHeader('content-disposition', 'attachment; filename="renoda-platform-disi-tedarikciler.csv"');
    res.send(CSV_BOM + csvLine(['Tedarikçi', 'Site', 'Proje sayısı']) + rows.map((r) => csvLine([r.supplierName, r.host, r.projectCount])).join(''));
  }

  /** Spelling and site: most projects first, then code-point order, so the same data always gives the same row. */
  private async suppliers(page: Prisma.Sql = Prisma.empty): Promise<ExternalSupplierDto[]> {
    const rows = await this.prisma.$queryRaw<ExternalSupplierDto[]>`
      WITH listed AS (
        SELECT supplier_key, count(DISTINCT project_id)::int AS projects
          FROM external_products WHERE supplier_key IS NOT NULL
         GROUP BY supplier_key HAVING count(DISTINCT project_id) >= ${MIN_REPORT_PROJECTS}
         ORDER BY projects DESC, supplier_key COLLATE "C" ${page}
      ), spellings AS (
        SELECT DISTINCT ON (supplier_key) supplier_key, supplier_name
          FROM external_products WHERE supplier_key IN (SELECT supplier_key FROM listed)
         GROUP BY supplier_key, supplier_name
         ORDER BY supplier_key, count(DISTINCT project_id) DESC, supplier_name COLLATE "C"
      ), hosts AS (
        SELECT DISTINCT ON (supplier_key) supplier_key, link_host
          FROM external_products WHERE link_host IS NOT NULL AND supplier_key IN (SELECT supplier_key FROM listed)
         GROUP BY supplier_key, link_host HAVING count(DISTINCT project_id) >= ${MIN_REPORT_PROJECTS}
         ORDER BY supplier_key, count(DISTINCT project_id) DESC, link_host COLLATE "C"
      )
      SELECT s.supplier_name AS "supplierName", h.link_host AS host, l.projects AS "projectCount"
        FROM listed l JOIN spellings s USING (supplier_key) LEFT JOIN hosts h USING (supplier_key)
       ORDER BY l.projects DESC, l.supplier_key COLLATE "C"`;
    return rows.map((r) => ({ ...r, host: r.host !== null && looksPersonal(r.host) ? null : r.host }));
  }

  private async counts(): Promise<{ listed: number; hidden: number }> {
    const [row] = await this.prisma.$queryRaw<{ listed: number; hidden: number }[]>`
      SELECT count(*) FILTER (WHERE projects >= ${MIN_REPORT_PROJECTS})::int AS listed,
             count(*) FILTER (WHERE projects < ${MIN_REPORT_PROJECTS})::int AS hidden
        FROM (SELECT count(DISTINCT project_id) AS projects FROM external_products WHERE supplier_key IS NOT NULL GROUP BY supplier_key) s`;
    return row!;
  }
}
