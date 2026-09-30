import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Req,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags, PartialType } from '@nestjs/swagger';
import { type Request } from 'express';
import { StoreLocationInputDto } from '../auth/dto/auth.dto';
import { type AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { VendorId } from '../common/decorators/vendor-id.decorator';
import { GeocoderPort } from '../geo/geocoder.port';
import { Role } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { TenantService } from '../tenancy/tenant.service';
import { VendorScoped } from '../tenancy/tenant.guard';

class UpdateStoreLocationDto extends PartialType(StoreLocationInputDto) {}

/**
 * FR-VND-03: store locations, geocoded on save. Allowed while PENDING so an applicant
 * can complete their profile; every query is scoped by the tenant id from the token.
 */
@ApiTags('vendor')
@ApiBearerAuth()
@Roles(Role.VENDOR_USER)
@VendorScoped({ access: 'draft' })
@Controller('vendor/locations')
export class VendorLocationsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenant: TenantService,
    private readonly geocoder: GeocoderPort,
  ) {}

  @Get()
  @ApiOperation({ summary: 'List own store locations' })
  list(@VendorId() vendorId: string) {
    return this.prisma.storeLocation.findMany({ where: { vendorId }, orderBy: { createdAt: 'asc' } });
  }

  @VendorScoped({ access: 'draft', ownerOnly: true })
  @Post()
  @ApiOperation({ summary: 'Add a store location (geocoded server-side when coordinates are omitted)' })
  async create(@VendorId() vendorId: string, @Body() dto: StoreLocationInputDto) {
    const coords = await this.resolveCoords(dto);
    return this.prisma.storeLocation.create({
      data: { vendorId, ...dto, ...coords },
    });
  }

  @Get(':id')
  @ApiOperation({ summary: 'Store location detail (404 for another tenant\'s location)' })
  async detail(
    @VendorId() vendorId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    const row = await this.prisma.storeLocation.findUnique({ where: { id } });
    return this.tenant.assertOwned(row, vendorId, {
      user,
      resourceType: 'StoreLocation',
      method: req.method,
      path: req.originalUrl,
    });
  }

  @VendorScoped({ access: 'draft', ownerOnly: true })
  @Patch(':id')
  @ApiOperation({ summary: 'Update a store location' })
  async update(
    @VendorId() vendorId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateStoreLocationDto,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    const row = await this.prisma.storeLocation.findUnique({ where: { id } });
    const owned = await this.tenant.assertOwned(row, vendorId, {
      user,
      resourceType: 'StoreLocation',
      method: req.method,
      path: req.originalUrl,
    });
    const addressChanged =
      (dto.address && dto.address !== owned.address) ||
      (dto.city && dto.city !== owned.city) ||
      (dto.district !== undefined && dto.district !== owned.district);
    const coords =
      dto.latitude !== undefined && dto.longitude !== undefined
        ? { latitude: dto.latitude, longitude: dto.longitude }
        : addressChanged
          ? await this.resolveCoords({
              address: dto.address ?? owned.address,
              city: dto.city ?? owned.city,
              district: dto.district ?? owned.district ?? undefined,
            })
          : {};
    return this.prisma.storeLocation.update({ where: { id: owned.id }, data: { ...dto, ...coords } });
  }

  @VendorScoped({ access: 'draft', ownerOnly: true })
  @Delete(':id')
  @HttpCode(204)
  @ApiOperation({ summary: 'Remove a store location (a vendor keeps at least one)' })
  async remove(
    @VendorId() vendorId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ): Promise<void> {
    const row = await this.prisma.storeLocation.findUnique({ where: { id } });
    const owned = await this.tenant.assertOwned(row, vendorId, {
      user,
      resourceType: 'StoreLocation',
      method: req.method,
      path: req.originalUrl,
    });
    const count = await this.prisma.storeLocation.count({ where: { vendorId } });
    if (count <= 1) {
      // FR-ACC-02 requires at least one location per vendor.
      throw new BadRequestException({
        code: 'LAST_LOCATION',
        message: 'A vendor must keep at least one store location.',
      });
    }
    await this.prisma.storeLocation.delete({ where: { id: owned.id } });
  }

  private async resolveCoords(dto: {
    address: string;
    city: string;
    district?: string;
    latitude?: number;
    longitude?: number;
  }): Promise<{ latitude?: number; longitude?: number }> {
    if (dto.latitude !== undefined && dto.longitude !== undefined) {
      return { latitude: dto.latitude, longitude: dto.longitude };
    }
    const hit = await this.geocoder.geocode({ address: dto.address, city: dto.city, district: dto.district });
    return hit ? { latitude: hit.latitude, longitude: hit.longitude } : {};
  }
}
