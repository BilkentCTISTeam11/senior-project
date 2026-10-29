import { Controller, Get } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiProperty, ApiTags } from '@nestjs/swagger';
import { Public } from '../common/decorators/public.decorator';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import { AnchorType, FixtureType } from '../generated/prisma/client';

class ProxyBounds {
  @ApiProperty() w!: number;
  @ApiProperty() d!: number;
  @ApiProperty() h!: number;
}
class ProxyRanges {
  @ApiProperty() widthMinCm!: number;
  @ApiProperty() widthMaxCm!: number;
  @ApiProperty() depthMinCm!: number;
  @ApiProperty() depthMaxCm!: number;
  @ApiProperty() heightMinCm!: number;
  @ApiProperty() heightMaxCm!: number;
}
class ProxyMeshResponse {
  @ApiProperty() id!: string;
  @ApiProperty() code!: string;
  @ApiProperty({ type: String, nullable: true }) categorySlug!: string | null;
  @ApiProperty({ type: [String] }) captureKeys!: string[];
  @ApiProperty({ enum: AnchorType }) anchorType!: AnchorType;
  @ApiProperty({ enum: FixtureType }) fixtureType!: FixtureType;
  @ApiProperty({ type: ProxyBounds }) bounds!: ProxyBounds;
  @ApiProperty({ type: ProxyRanges }) ranges!: ProxyRanges;
  @ApiProperty() glbUrl!: string;
}

@ApiTags('catalog')
@Controller('proxy-meshes')
export class ProxyMeshesController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
  ) {}
  @Public()
  @Get()
  @ApiOperation({ summary: 'Active captured-item proxy templates, ordered by code' })
  @ApiOkResponse({ type: ProxyMeshResponse, isArray: true })
  async list(): Promise<ProxyMeshResponse[]> {
    const rows = await this.prisma.proxyMeshTemplate.findMany({
      where: { status: 'ACTIVE' },
      orderBy: { code: 'asc' },
      select: {
        id: true,
        code: true,
        captureKeys: true,
        anchorType: true,
        fixtureType: true,
        glbKey: true,
        boundsWidth: true,
        boundsDepth: true,
        boundsHeight: true,
        widthMinCm: true,
        widthMaxCm: true,
        depthMinCm: true,
        depthMaxCm: true,
        heightMinCm: true,
        heightMaxCm: true,
        category: { select: { slug: true } },
      },
    });
    return rows.map((row) => ({
      id: row.id,
      code: row.code,
      categorySlug: row.category?.slug ?? null,
      captureKeys: row.captureKeys,
      anchorType: row.anchorType,
      fixtureType: row.fixtureType,
      glbUrl: this.storage.publicUrlFor(row.glbKey),
      bounds: { w: row.boundsWidth, d: row.boundsDepth, h: row.boundsHeight },
      ranges: {
        widthMinCm: row.widthMinCm,
        widthMaxCm: row.widthMaxCm,
        depthMinCm: row.depthMinCm,
        depthMaxCm: row.depthMaxCm,
        heightMinCm: row.heightMinCm,
        heightMaxCm: row.heightMaxCm,
      },
    }));
  }
}
