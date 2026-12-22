import { Controller, Get, Header } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Public } from '../common/decorators/public.decorator';
import { PrismaService } from '../prisma/prisma.service';
import { LightProfilesCatalogueResponse } from './dto/light-profile.dto';

@ApiTags('catalog')
@Controller('light-profiles')
export class LightProfilesController {
  constructor(private readonly prisma: PrismaService) {}

  @Public()
  @Get()
  @Header('Cache-Control', 'public, max-age=300')
  @ApiOperation({ summary: 'S7-02 (Işık-2): Built-in IES light profiles and allowed profiles per LightProfileType' })
  @ApiOkResponse({ type: LightProfilesCatalogueResponse })
  async list(): Promise<LightProfilesCatalogueResponse> {
    const [profiles, mappings] = await Promise.all([
      this.prisma.lightProfile.findMany({ orderBy: { sortOrder: 'asc' } }),
      this.prisma.lightTypeProfile.findMany({ orderBy: [{ lightType: 'asc' }, { sortOrder: 'asc' }] }),
    ]);

    const types: Record<string, string[]> = {};
    for (const m of mappings) {
      (types[m.lightType] ??= []).push(m.profileId);
    }

    return {
      version: 1,
      licence: 'CC0-1.0',
      profiles: profiles.map((p) => ({
        id: p.id,
        name: { tr: p.nameTr, en: p.nameEn },
        iesUrl: p.iesUrl,
        sha256: p.sha256,
        symmetric: p.symmetric,
        lumens: p.lumens,
        cct: p.cct,
        licence: p.licence,
        sourceUrl: p.sourceUrl,
      })),
      types,
    };
  }
}
