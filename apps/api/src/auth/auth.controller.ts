import { Body, Controller, Get, HttpCode, Param, Post, Req, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiCreatedResponse, ApiDefaultResponse, ApiNoContentResponse, ApiOkResponse, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { type Request, type Response } from 'express';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { ApiErrorDto } from '../common/dto/api-error.response';
import { Public } from '../common/decorators/public.decorator';
import { requestSurface } from '../common/surface';
import { AppConfigService } from '../config/app-config.service';
import { AuthService } from './auth.service';
import { type AuthUser, type TokenPair } from './auth.types';
import { LoginDto, RefreshDto, RegisterUserDto, RegisterVendorDto, VerifyEmailDto } from './dto/auth.dto';
import { AcceptVendorInviteDto, ChangePasswordDto, ForgotPasswordDto, ResetPasswordDto } from './dto/auth.dto';
import { SessionResponse, TokenPairResponse } from './dto/auth.response';

export const REFRESH_COOKIE = 'keyif_rt';
/** The cookie is scoped to the auth routes; clearing it must name the same path. */
export const REFRESH_COOKIE_PATH = '/api/v1/auth';

@ApiTags('auth')
@ApiDefaultResponse({ type: ApiErrorDto })
@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly config: AppConfigService,
  ) {}

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('register')
  @ApiOperation({ summary: 'Register as an End User (FR-ACC-01)' })
  @ApiResponse({ status: 201, description: 'Account created and active; tokens returned' })
  @ApiCreatedResponse({ type: TokenPairResponse })
  @ApiResponse({ status: 409, description: 'E-mail already registered' })
  async register(
    @Body() dto: RegisterUserDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<TokenPair> {
    const tokens = await this.auth.registerUser(dto, req.headers['user-agent'], { surface: requestSurface(req) });
    this.setRefreshCookie(res, tokens.refreshToken);
    return tokens;
  }

  @Public()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('register-vendor')
  @ApiOperation({ summary: 'Apply for a Vendor account (FR-ACC-02) — stays pending until admin approval' })
  @ApiCreatedResponse({ type: TokenPairResponse })
  async registerVendor(
    @Body() dto: RegisterVendorDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<TokenPair> {
    const tokens = await this.auth.registerVendor(dto, req.headers['user-agent'], { surface: requestSurface(req) });
    this.setRefreshCookie(res, tokens.refreshToken);
    return tokens;
  }

  @Public()
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Get('vendor-invites/:token')
  @ApiOperation({ summary: 'Who a vendor team invitation is for (V19)' })
  vendorInvite(@Param('token') token: string) {
    return this.auth.vendorInviteInfo(token);
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('vendor-invites/accept')
  @ApiOperation({ summary: 'Accept a vendor team invitation: creates the account and signs it in (V19)' })
  @ApiCreatedResponse({ type: TokenPairResponse })
  async acceptVendorInvite(
    @Body() dto: AcceptVendorInviteDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<TokenPair> {
    const tokens = await this.auth.acceptVendorInvite(dto.token, dto.password, req.headers['user-agent'], { surface: requestSurface(req) });
    this.setRefreshCookie(res, tokens.refreshToken);
    return tokens;
  }

  @Public()
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Get('admin-invites/:token')
  @ApiOperation({ summary: 'Who an admin team invitation is for (A14)' })
  adminInvite(@Param('token') token: string) {
    return this.auth.adminInviteInfo(token);
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('admin-invites/accept')
  @ApiOperation({ summary: 'Accept an admin team invitation: creates the admin account and signs it in (A14)' })
  @ApiCreatedResponse({ type: TokenPairResponse })
  async acceptAdminInvite(
    @Body() dto: AcceptVendorInviteDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<TokenPair> {
    const tokens = await this.auth.acceptAdminInvite(dto.token, dto.password, req.headers['user-agent'], { surface: requestSurface(req) });
    this.setRefreshCookie(res, tokens.refreshToken);
    return tokens;
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(200)
  @Post('login')
  @ApiOperation({ summary: 'Sign in (FR-ACC-03)' })
  @ApiOkResponse({ type: TokenPairResponse })
  async login(
    @Body() dto: LoginDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<TokenPair> {
    const tokens = await this.auth.login(dto, req.headers['user-agent'], { surface: requestSurface(req) });
    this.setRefreshCookie(res, tokens.refreshToken);
    return tokens;
  }

  @Public()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @HttpCode(200)
  @Post('refresh')
  @ApiOperation({ summary: 'Rotate the refresh token and get a new access token' })
  @ApiOkResponse({ type: TokenPairResponse })
  async refresh(
    @Body() dto: RefreshDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<TokenPair> {
    const presented = dto.refreshToken ?? (req.cookies?.[REFRESH_COOKIE] as string | undefined) ?? '';
    const tokens = await this.auth.refresh(presented, req.headers['user-agent'], { surface: requestSurface(req) });
    this.setRefreshCookie(res, tokens.refreshToken);
    return tokens;
  }

  @Public()
  @HttpCode(204)
  @Post('logout')
  @ApiOperation({ summary: 'Revoke the current session' })
  @ApiNoContentResponse()
  async logout(
    @Body() dto: RefreshDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<void> {
    await this.auth.logout(dto.refreshToken ?? (req.cookies?.[REFRESH_COOKIE] as string | undefined));
    res.clearCookie(REFRESH_COOKIE, { path: REFRESH_COOKIE_PATH });
  }

  @Public()
  @Throttle({ default: { limit: 3, ttl: 60_000 } })
  @HttpCode(204)
  @Post('forgot-password')
  @ApiOperation({ summary: 'Send a single-use password reset link if the account exists' })
  @ApiNoContentResponse()
  forgotPassword(@Body() dto: ForgotPasswordDto): void {
    this.auth.forgotPassword(dto.email);
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(204)
  @Post('reset-password')
  @ApiOperation({ summary: 'Reset password using an e-mailed link and revoke all sessions' })
  @ApiNoContentResponse()
  resetPassword(@Body() dto: ResetPasswordDto): Promise<void> {
    return this.auth.resetPassword(dto.token, dto.password);
  }

  @ApiBearerAuth()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @HttpCode(200)
  @Post('change-password')
  @ApiOperation({ summary: 'Change password, revoke all sessions and issue a new pair' })
  @ApiOkResponse({ type: TokenPairResponse })
  async changePassword(
    @CurrentUser() user: AuthUser,
    @Body() dto: ChangePasswordDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<TokenPair> {
    const tokens = await this.auth.changePassword(
      user.id,
      dto.currentPassword,
      dto.newPassword,
      req.headers['user-agent'],
      { surface: requestSurface(req) },
    );
    this.setRefreshCookie(res, tokens.refreshToken);
    return tokens;
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(204)
  @Post('verify-email')
  @ApiOperation({ summary: 'Confirm the e-mail address from the link sent at registration' })
  @ApiNoContentResponse()
  async verifyEmail(@Body() dto: VerifyEmailDto): Promise<void> {
    await this.auth.verifyEmail(dto.token);
  }

  @ApiBearerAuth()
  @Throttle({ default: { limit: 3, ttl: 60_000 } })
  @HttpCode(204)
  @Post('resend-verification')
  @ApiOperation({ summary: 'Send the verification e-mail again' })
  @ApiNoContentResponse()
  async resend(@CurrentUser() user: AuthUser): Promise<void> {
    await this.auth.resendVerification(user.id);
  }

  @ApiBearerAuth()
  @Get('session')
  @ApiOperation({ summary: 'Principal embedded in the current access token' })
  @ApiOkResponse({ type: SessionResponse })
  session(@CurrentUser() user: AuthUser): AuthUser {
    return user;
  }

  private setRefreshCookie(res: Response, token: string): void {
    res.cookie(REFRESH_COOKIE, token, {
      httpOnly: true,
      secure: this.config.isProduction,
      sameSite: 'lax',
      path: '/api/v1/auth',
      maxAge: 30 * 24 * 60 * 60 * 1000,
    });
  }
}
