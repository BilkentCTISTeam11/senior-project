import { Body, Controller, HttpCode, Post, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiDefaultResponse, ApiOkResponse, ApiOperation, ApiProperty, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { IsBoolean, IsIn, IsString, MaxLength } from 'class-validator';
import { type Request } from 'express';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { ApiErrorDto } from '../../common/dto/api-error.response';
import { requestSurface } from '../../common/surface';
import { type AuthUser } from '../auth.types';
import { clientInfo } from '../events/client-info';
import { MAX_PUBLIC_KEY_B64, MAX_SIGNATURE_B64 } from './device-signature';
import { DeviceService, type DevicePlatform } from './device.service';

export class BindDeviceDto {
  @ApiProperty({ description: 'EC P-256 public key, SubjectPublicKeyInfo DER in base64' })
  @IsString()
  @MaxLength(MAX_PUBLIC_KEY_B64)
  publicKey!: string;

  @ApiProperty({ description: 'ECDSA-SHA256 signature (DER, base64) of "renoda-device-bind-v1\\n<sid>\\n<publicKey>"' })
  @IsString()
  @MaxLength(MAX_SIGNATURE_B64)
  proof!: string;

  @ApiProperty({ enum: ['ios', 'android'] })
  @IsIn(['ios', 'android'])
  platform!: DevicePlatform;

  @ApiProperty({ description: 'True when the key lives in the Secure Enclave or the Android hardware keystore' })
  @IsBoolean()
  hardwareBacked!: boolean;
}

export class BindDeviceResponse {
  @ApiProperty() deviceId!: string;
  @ApiProperty({ type: String, format: 'date-time' }) boundAt!: string;
}

/**
 * M5 (docs/architecture/mobile-admin-vendor-access.md O3): the phone registers the key its refreshes will be signed with.
 * 404 DEVICE_BINDING_OFF while DEVICE_BINDING=off.
 */
@ApiTags('auth')
@ApiBearerAuth()
@ApiDefaultResponse({ type: ApiErrorDto })
@Controller('auth/device')
export class DeviceController {
  constructor(private readonly devices: DeviceService) {}

  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(200)
  @Post()
  @ApiOperation({ summary: 'M5: bind this session to a key in the phone (right after sign-in; once per session)' })
  @ApiOkResponse({ type: BindDeviceResponse })
  bind(@CurrentUser() user: AuthUser, @Body() dto: BindDeviceDto, @Req() req: Request): Promise<BindDeviceResponse> {
    return this.devices.bind(user, dto, { surface: requestSurface(req), client: clientInfo(req) });
  }
}
