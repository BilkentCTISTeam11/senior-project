import { Body, Controller, Get, HttpCode, Post, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiDefaultResponse, ApiOkResponse, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { IsOptional, IsString, Matches, MaxLength } from 'class-validator';
import { type Request } from 'express';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { ApiErrorDto } from '../../common/dto/api-error.response';
import { requestSurface } from '../../common/surface';
import { type AuthUser } from '../auth.types';
import { clientInfo } from '../events/client-info';
import { STEP_UP_WINDOW_SECONDS, stepUpOff, StepUpService } from './step-up.service';

export class StepUpDto {
  @ApiPropertyOptional({ example: '123456', description: 'Six digits from the authenticator app (accounts with a sign-in code).' })
  @IsOptional()
  @Matches(/^\s*\d{6}\s*$/)
  code?: string;

  @ApiPropertyOptional({ description: 'The account password (accounts without a sign-in code).' })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  password?: string;
}

export class StepUpResponse {
  @ApiProperty({ type: String, format: 'date-time', description: 'Until when risky actions of this session need no new check' })
  freshUntil!: string;
  @ApiProperty({ type: Number }) windowSeconds!: number;
}

export class StepUpStatusResponse {
  @ApiProperty({ enum: ['log', 'enforce'] }) mode!: 'log' | 'enforce';
  @ApiProperty({ enum: ['totp', 'password'], description: 'What POST /auth/step-up asks of this account' }) method!: 'totp' | 'password';
  @ApiPropertyOptional({ type: String, format: 'date-time', nullable: true }) freshUntil!: string | null;
  @ApiProperty({ type: Number }) windowSeconds!: number;
}

/**
 * M4 (docs/architecture/mobile-admin-vendor-access.md O5): the fresh check before risky actions. 404 STEP_UP_OFF while STEP_UP=off.
 * The check holds for the session (every client of it, the app and its panels) for five minutes; the tokens do not change.
 */
@ApiTags('auth')
@ApiBearerAuth()
@ApiDefaultResponse({ type: ApiErrorDto })
@Controller('auth/step-up')
export class StepUpController {
  constructor(private readonly stepUp: StepUpService) {}

  @Get()
  @ApiOperation({ summary: 'M4: what the fresh check asks of this account, and until when this session is fresh' })
  @ApiOkResponse({ type: StepUpStatusResponse })
  async status(@CurrentUser() user: AuthUser): Promise<StepUpStatusResponse> {
    const mode = this.stepUp.mode;
    if (mode === 'off') throw stepUpOff();
    const until = await this.stepUp.freshUntil(user);
    return { mode, method: await this.stepUp.methodFor(user), freshUntil: until ? new Date(until).toISOString() : null, windowSeconds: STEP_UP_WINDOW_SECONDS };
  }

  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(200)
  @Post()
  @ApiOperation({
    summary: 'M4: pass the fresh check (the sign-in code, or the password for an account without one); wrong input answers 403 STEP_UP_CODE_INVALID or STEP_UP_PASSWORD_INVALID',
  })
  @ApiOkResponse({ type: StepUpResponse })
  async verify(@CurrentUser() user: AuthUser, @Body() dto: StepUpDto, @Req() req: Request): Promise<StepUpResponse> {
    const until = await this.stepUp.verify(user, { code: dto.code, password: dto.password }, clientInfo(req), requestSurface(req));
    return { freshUntil: new Date(until).toISOString(), windowSeconds: STEP_UP_WINDOW_SECONDS };
  }
}
