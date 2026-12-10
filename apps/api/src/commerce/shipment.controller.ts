import { BadRequestException, Body, Controller, Get, Header, Headers, Param, ParseUUIDPipe, Post, StreamableFile, UploadedFiles, UseInterceptors } from '@nestjs/common';
import { FilesInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiCreatedResponse, ApiHeader, ApiOkResponse, ApiProduces, ApiProperty, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { z } from 'zod';
import { type AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { CustomerOnly, Roles } from '../common/decorators/roles.decorator';
import { VendorId } from '../common/decorators/vendor-id.decorator';
import { Role } from '../generated/prisma/client';
import { VendorScoped } from '../tenancy/tenant.guard';
import { MAX_SHIPMENT_INPUT, MAX_SHIPMENT_PHOTOS } from './shipment-photos';
import { CommerceShipmentService } from './shipment.service';

const trackingPattern = /^[A-Za-z0-9][A-Za-z0-9 -]{2,63}$/;
const upload = z.strictObject({
  trackingNumber: z.string().trim().regex(trackingPattern),
  revision: z.string().regex(/^\d{1,10}$/).transform(Number).pipe(z.int().min(0).max(2147483647)),
});

class ShipmentPhotoResponse {
  @ApiProperty({ type: String, format: 'uuid' }) id!: string;
}

class ShipmentResponse {
  @ApiProperty({ type: String, format: 'uuid' }) orderId!: string;
  @ApiProperty() trackingNumber!: string;
  @ApiProperty({ type: String, format: 'date-time' }) shippedAt!: Date;
  @ApiProperty({ type: [ShipmentPhotoResponse] }) photos!: ShipmentPhotoResponse[];
}

@ApiTags('commerce')
@ApiBearerAuth()
@Roles(Role.VENDOR_USER)
@VendorScoped({ access: 'approved', ownerOnly: true })
@Controller('vendor/commerce/orders/:id/shipment')
export class VendorShipmentController {
  constructor(private readonly shipments: CommerceShipmentService) {}

  @Post()
  @Throttle({ default: { limit: 8, ttl: 60_000 } })
  @UseInterceptors(FilesInterceptor('photos', MAX_SHIPMENT_PHOTOS, {
    limits: { files: MAX_SHIPMENT_PHOTOS, fileSize: MAX_SHIPMENT_INPUT, fields: 2, fieldSize: 128, parts: 6 },
  }))
  @ApiConsumes('multipart/form-data')
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiBody({ schema: { type: 'object', required: ['trackingNumber', 'revision', 'photos'], properties: {
    trackingNumber: { type: 'string', pattern: trackingPattern.source },
    revision: { type: 'string', pattern: '^\\d{1,10}$' },
    photos: { type: 'array', minItems: 1, maxItems: MAX_SHIPMENT_PHOTOS, items: { type: 'string', format: 'binary' } },
  } } })
  @Header('Cache-Control', 'private, no-store')
  @ApiCreatedResponse({ type: ShipmentResponse })
  ship(@VendorId() vendorId: string, @CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) orderId: string,
    @Headers('idempotency-key') key: string | undefined, @Body() body: unknown, @UploadedFiles() files: Express.Multer.File[] | undefined) {
    if (!key || !/^[A-Za-z0-9._:-]{16,128}$/.test(key)) throw new BadRequestException({ code: 'COMMERCE_IDEMPOTENCY_KEY_INVALID' });
    const input = upload.safeParse(body);
    if (!input.success) throw new BadRequestException({ code: 'COMMERCE_SHIPMENT_INVALID', message: 'Check the tracking number and order revision.' });
    return this.shipments.ship(orderId, vendorId, user.id, key, input.data, files ?? []);
  }

  @Get()
  @Header('Cache-Control', 'private, no-store')
  @ApiOkResponse({ type: ShipmentResponse })
  read(@VendorId() vendorId: string, @Param('id', ParseUUIDPipe) orderId: string) {
    return this.shipments.read({ vendorId }, orderId);
  }

  @Get('photos/:photoId')
  @Header('Cache-Control', 'private, no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  @ApiProduces('image/jpeg')
  @ApiOkResponse({ schema: { type: 'string', format: 'binary' } })
  async photo(@VendorId() vendorId: string, @Param('id', ParseUUIDPipe) orderId: string, @Param('photoId', ParseUUIDPipe) photoId: string) {
    return new StreamableFile(await this.shipments.image({ vendorId }, orderId, photoId), { type: 'image/jpeg' });
  }
}

@ApiTags('commerce')
@ApiBearerAuth()
@CustomerOnly()
@Controller('commerce/orders/:id/shipment')
export class BuyerShipmentController {
  constructor(private readonly shipments: CommerceShipmentService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  @ApiOkResponse({ type: ShipmentResponse })
  read(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) orderId: string) {
    return this.shipments.read({ buyerId: user.id }, orderId);
  }

  @Get('photos/:photoId')
  @Header('Cache-Control', 'private, no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  @ApiProduces('image/jpeg')
  @ApiOkResponse({ schema: { type: 'string', format: 'binary' } })
  async photo(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) orderId: string, @Param('photoId', ParseUUIDPipe) photoId: string) {
    return new StreamableFile(await this.shipments.image({ buyerId: user.id }, orderId, photoId), { type: 'image/jpeg' });
  }
}
