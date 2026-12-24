import { Body, Controller, Get, HttpCode, Logger, Param, Post, Req, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiCreatedResponse, ApiDefaultResponse, ApiNoContentResponse, ApiOkResponse, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { type Request, type Response } from 'express';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { ApiErrorDto } from '../common/dto/api-error.response';
import { Public } from '../common/decorators/public.decorator';
import {
  cookieOriginAllowed,
  originRefusedError,
  requestSurface,
  strictRequestSurface,
  type Surface,
  surfaceExpectedOrigins,
  surfaceVerdict,
} from '../common/surface';
import { AppConfigService } from '../config/app-config.service';
import { AuthService } from './auth.service';
import { clientInfo } from './events/client-info';
import { type AuthUser, type TokenPair } from './auth.types';
import { LoginDto, RefreshDto, RegisterUserDto, RegisterVendorDto, VerifyEmailDto } from './dto/auth.dto';
import { AcceptVendorInviteDto, ChangePasswordDto, ForgotPasswordDto, ResetPasswordDto } from './dto/auth.dto';
import { SessionResponse, TokenPairResponse } from './dto/auth.response';
import { MfaEnrollConfirmDto, MfaEnrollConfirmResponse, MfaEnrollStartDto, MfaEnrollStartResponse, MfaStatusResponse, MfaVerifyDto } from './mfa/mfa.dto';
import { MfaService } from './mfa/mfa.service';

export const REFRESH_COOKIE = 'keyif_rt';
/** The cookie is scoped to the auth routes; clearing it must name the same path. */
export const REFRESH_COOKIE_PATH = '/api/v1/auth';

/**
 * Both readings of `X-Renoda-Surface`: `surface` (missing = `all`, for M1 to M5 and the records) and `strictSurface` (missing =
 * `null`, for the P3a role rule, which fails closed under SURFACE_ENFORCEMENT=enforce).
 */
function surfaces(req: Request): { surface: Surface; strictSurface: Surface | null } {
  return { surface: requestSurface(req), strictSurface: strictRequestSurface(req) };
}

@ApiTags('auth')
@ApiDefaultResponse({ type: ApiErrorDto })
@Controller('auth')
export class AuthController {
  private readonly log = new Logger(AuthController.name);

  constructor(
    private readonly auth: AuthService,
    private readonly config: AppConfigService,
    private readonly mfa: MfaService,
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
    const tokens = await this.auth.registerUser(dto, req.headers['user-agent'], { ...surfaces(req), client: clientInfo(req) });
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
    const tokens = await this.auth.registerVendor(dto, req.headers['user-agent'], { ...surfaces(req), client: clientInfo(req) });
    this.setRefreshCookie(res, tokens.refreshToken);
    return tokens;
  }

  @Public()
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Get('vendor-invites/:token')
  @ApiOperation({ summary: 'Who a vendor team invitation is for (V19)' })
  vendorInvite(@Param('token') token: string, @Req() req: Request) {
    return this.auth.vendorInviteInfo(token, surfaces(req));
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
    const tokens = await this.auth.acceptVendorInvite(dto.token, dto.password, req.headers['user-agent'], { ...surfaces(req), client: clientInfo(req) });
    this.setRefreshCookie(res, tokens.refreshToken);
    return tokens;
  }

  @Public()
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Get('admin-invites/:token')
  @ApiOperation({ summary: 'Who an admin team invitation is for (A14)' })
  adminInvite(@Param('token') token: string, @Req() req: Request) {
    return this.auth.adminInviteInfo(token, surfaces(req));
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
    const tokens = await this.auth.acceptAdminInvite(dto.token, dto.password, req.headers['user-agent'], { ...surfaces(req), client: clientInfo(req) });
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
    const tokens = await this.auth.login(dto, req.headers['user-agent'], { ...surfaces(req), client: clientInfo(req) });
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
    this.checkCookieOrigin(req, dto, 'refresh'); // before rotation: a refused request does not burn the token
    const presented = dto.refreshToken ?? (req.cookies?.[REFRESH_COOKIE] as string | undefined) ?? '';
    const tokens = await this.auth.refresh(presented, req.headers['user-agent'], {
      ...surfaces(req),
      client: clientInfo(req),
      deviceSignature: dto.deviceSignature,
    });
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
    this.checkCookieOrigin(req, dto, 'logout'); // before the revoke and before the cookie is cleared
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
  resetPassword(@Body() dto: ResetPasswordDto, @Req() req: Request): Promise<void> {
    return this.auth.resetPassword(dto.token, dto.password, surfaces(req));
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
      { ...surfaces(req), amr: user.amr, signedInAt: user.sat, sessionId: user.sid, client: clientInfo(req) },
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
  async verifyEmail(@Body() dto: VerifyEmailDto, @Req() req: Request): Promise<void> {
    await this.auth.verifyEmail(dto.token, surfaces(req));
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

  // ───────────────────────── second factor (M2) ─────────────────────────

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(200)
  @Post('mfa/verify')
  @ApiOperation({ summary: 'M2: second sign-in step: the ticket from 401 MFA_REQUIRED plus a code (or a recovery code)' })
  @ApiOkResponse({ type: TokenPairResponse })
  async mfaVerify(@Body() dto: MfaVerifyDto, @Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<TokenPair> {
    const tokens = await this.auth.verifyMfa(dto.ticket, { code: dto.code, recoveryCode: dto.recoveryCode }, req.headers['user-agent'], {
      ...surfaces(req),
      client: clientInfo(req),
    });
    this.setRefreshCookie(res, tokens.refreshToken);
    return tokens;
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(200)
  @Post('mfa/enroll/start')
  @ApiOperation({ summary: 'M2: start setting the sign-in code up (enrollment ticket, or a signed-in session with its password). Admins: admin surface only' })
  @ApiOkResponse({ type: MfaEnrollStartResponse })
  mfaEnrollStart(@Body() dto: MfaEnrollStartDto, @Req() req: Request & { user?: AuthUser }) {
    return this.auth.startMfaEnrollment({ ticket: dto.ticket, userId: req.user?.id, password: dto.password }, { ...surfaces(req), client: clientInfo(req) });
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(200)
  @Post('mfa/enroll/confirm')
  @ApiOperation({ summary: 'M2: confirm the set-up with a first code; returns tokens and ten recovery codes (shown once); closes other sessions' })
  @ApiOkResponse({ type: MfaEnrollConfirmResponse })
  async mfaEnrollConfirm(
    @Body() dto: MfaEnrollConfirmDto,
    @Req() req: Request & { user?: AuthUser },
    @Res({ passthrough: true }) res: Response,
  ): Promise<TokenPair & { recoveryCodes: string[] }> {
    const out = await this.auth.confirmMfaEnrollment({ ticket: dto.ticket, userId: req.user?.id, code: dto.code }, req.headers['user-agent'], {
      ...surfaces(req),
      client: clientInfo(req),
      sessionId: dto.ticket ? undefined : req.user?.sid,
    });
    this.setRefreshCookie(res, out.refreshToken);
    return out;
  }

  @ApiBearerAuth()
  @Get('mfa')
  @ApiOperation({ summary: 'M2: whether the signed-in account has a sign-in code, and whether it is required' })
  @ApiOkResponse({ type: MfaStatusResponse })
  mfaStatus(@CurrentUser() user: AuthUser) {
    return this.mfa.status(user.id, user.role);
  }

  /**
   * Subdomains P3b (docs/architecture/subdomains-partner-admin.md 3.4): a refresh or logout without a token in the body (so the
   * cookie is what counts, and logout clears it) must come from the page of its own surface: an `Origin` equal to the surface's public origin, or
   * `Sec-Fetch-Site: same-origin`. The three hosts are the same site, so `SameSite=Lax` does not stop a sibling host. A body token
   * (the native app) is not checked. Under SURFACE_ENFORCEMENT: `off` nothing is evaluated, `log` logs, `enforce` answers
   * 403 ORIGIN_REFUSED.
   */
  private checkCookieOrigin(req: Request, dto: RefreshDto, route: 'refresh' | 'logout'): void {
    // Checked with or without the cookie: a cross-site form post carries no Lax cookie, and logout would still clear it.
    if (dto.refreshToken != null) return;
    const mode = this.config.surfaceRule.mode;
    if (mode === 'off') return;
    const surface = strictRequestSurface(req);
    const verdict = surfaceVerdict(mode, () =>
      cookieOriginAllowed(
        { origin: req.headers.origin, secFetchSite: req.headers['sec-fetch-site'] },
        surfaceExpectedOrigins(surface, this.config.surfaceOrigins),
      ),
    );
    if (verdict === 'allow') return;
    const origin = req.headers.origin ?? 'none';
    if (verdict === 'log') {
      this.log.warn({ route, surface: surface ?? 'none', origin }, 'surface origin rule would refuse this cookie request');
      return;
    }
    throw originRefusedError();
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
