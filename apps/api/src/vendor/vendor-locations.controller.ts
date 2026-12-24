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
  Put,
  Req,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags, PartialType } from '@nestjs/swagger';
import { type Request } from 'express';
import { StoreLocationInputDto } from '../auth/dto/auth.dto';
import { type AuthUser } from '../auth/auth.types';
import { withVendorLock } from '../billing/vendor-scan-credits.service';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { VendorId } from '../common/decorators/vendor-id.decorator';
import { GeocoderPort } from '../geo/geocoder.port';
import { Prisma, Role } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { TenantService } from '../tenancy/tenant.service';
import { VendorScoped } from '../tenancy/tenant.guard';
import { distanceMeters, PIN_VERIFIED_WITHIN_M } from './geo-distance';

class UpdateStoreLocationDto extends PartialType(StoreLocationInputDto) {}

const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
type Hours = Partial<Record<(typeof DAYS)[number], { open: string; close: string } | null>>;

/** Opening hours: a weekday key maps to { open, close } (HH:MM) or null when closed; unknown keys are refused. */
function parseHours(input: unknown): Hours {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new BadRequestException({ code: 'HOURS_INVALID', message: 'Opening hours must be an object keyed by weekday.' });
  }
  const out: Hours = {};
  for (const [day, value] of Object.entries(input)) {
    if (!(DAYS as readonly string[]).includes(day)) {
      throw new BadRequestException({ code: 'HOURS_INVALID', message: `Unknown weekday ${day}.` });
    }
    if (value === null) {
      out[day as (typeof DAYS)[number]] = null;
      continue;
    }
    const { open, close } = (value ?? {}) as { open?: unknown; close?: unknown };
    if (typeof open !== 'string' || typeof close !== 'string' || !TIME.test(open) || !TIME.test(close) || open >= close) {
      throw new BadRequestException({ code: 'HOURS_INVALID', message: `Invalid hours for ${day}: use HH:MM and open before close.` });
    }
    out[day as (typeof DAYS)[number]] = { open, close };
  }
  return out;
}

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
    // A moved pin or a changed address has to be checked again.
    const moved = 'latitude' in coords || 'longitude' in coords || Boolean(addressChanged);
    return this.prisma.storeLocation.update({
      where: { id: owned.id },
      data: { ...dto, ...coords, ...(moved ? { verifiedAt: null, pinDeviationM: null } : {}) },
    });
  }

  @VendorScoped({ access: 'draft', ownerOnly: true })
  @Put(':id/hours')
  @ApiOperation({ summary: 'Set the weekly opening hours and whether visits are by appointment only' })
  async setHours(
    @VendorId() vendorId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: { openingHours?: unknown; appointmentOnly?: unknown },
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    const owned = await this.tenant.assertOwned(await this.prisma.storeLocation.findUnique({ where: { id } }), vendorId, {
      user,
      resourceType: 'StoreLocation',
      method: req.method,
      path: req.originalUrl,
    });
    if (body.appointmentOnly !== undefined && typeof body.appointmentOnly !== 'boolean') {
      throw new BadRequestException({ code: 'HOURS_INVALID', message: 'appointmentOnly must be true or false.' });
    }
    const hours = body.openingHours === undefined ? undefined : (parseHours(body.openingHours) as Prisma.InputJsonValue);
    return this.prisma.storeLocation.update({
      where: { id: owned.id },
      data: { openingHours: hours, appointmentOnly: body.appointmentOnly as boolean | undefined },
    });
  }

  @VendorScoped({ access: 'draft', ownerOnly: true })
  @Post(':id/verify')
  @ApiOperation({ summary: 'Check the pin against the geocoded address; close enough marks the location verified' })
  async verify(
    @VendorId() vendorId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    const owned = await this.tenant.assertOwned(await this.prisma.storeLocation.findUnique({ where: { id } }), vendorId, {
      user,
      resourceType: 'StoreLocation',
      method: req.method,
      path: req.originalUrl,
    });
    if (owned.latitude === null || owned.longitude === null) {
      throw new BadRequestException({ code: 'NO_PIN', message: 'Place the pin on the map first.' });
    }
    const hit = await this.geocoder.geocode({ address: owned.address, city: owned.city, district: owned.district ?? undefined });
    if (!hit) return { status: 'UNAVAILABLE' as const, deviationM: null, verifiedAt: null };
    const deviationM = distanceMeters({ latitude: owned.latitude, longitude: owned.longitude }, hit);
    const verified = deviationM <= PIN_VERIFIED_WITHIN_M;
    const updated = await this.prisma.storeLocation.update({
      where: { id: owned.id },
      data: { pinDeviationM: deviationM, verifiedAt: verified ? new Date() : null },
    });
    return { status: verified ? ('VERIFIED' as const) : ('MISMATCH' as const), deviationM, verifiedAt: updated.verifiedAt };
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
    // GENEL-13: counted under the store's lock, so removals sent at once cannot take the last one. The location itself is left out
    // of the count: one that a simultaneous request has just removed is simply gone.
    await withVendorLock(this.prisma, vendorId, this.prisma, async (tx) => {
      const others = await tx.storeLocation.count({ where: { vendorId, id: { not: owned.id } } });
      if (others === 0) {
        // FR-ACC-02 requires at least one location per vendor.
        throw new BadRequestException({
          code: 'LAST_LOCATION',
          message: 'A vendor must keep at least one store location.',
        });
      }
      await tx.storeLocation.deleteMany({ where: { id: owned.id, vendorId } });
    });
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
