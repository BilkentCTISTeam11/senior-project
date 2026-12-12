import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiDefaultResponse, ApiNoContentResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { type AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { CustomerOnly } from '../common/decorators/roles.decorator';
import { ApiErrorDto } from '../common/dto/api-error.response';
import { OwnProfessionalResponse, ProfessionalDocumentLinkResponse, ProfessionalDocumentResponse, SubmitProfessionalDto } from './professional.dto';
import { MAX_DOCUMENT_BYTES, ProfessionalService } from './professional.service';

/**
 * PRO-V1-1: the applicant's side of the verified professional profile. Customers (END_USER) only: no new Role, and
 * vendor and admin accounts are not professionals. Verification is independent of the plan (docs/strategy/02 §3).
 */
@ApiTags('users')
@ApiBearerAuth()
@ApiDefaultResponse({ type: ApiErrorDto })
@CustomerOnly()
@Controller('users/me/professional')
export class ProfessionalController {
  constructor(private readonly professional: ProfessionalService) {}

  @Get()
  @ApiOperation({ summary: 'My professional profile (status, decision reason, documents); `profile` is null when none' })
  @ApiOkResponse({ type: OwnProfessionalResponse })
  async own(@CurrentUser() user: AuthUser) {
    return { profile: await this.professional.own(user.id) };
  }

  @Put()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({ summary: 'Apply, edit a pending application, or re-apply after a rejection or revocation (→ PENDING); needs a verified e-mail' })
  @ApiOkResponse({ type: OwnProfessionalResponse })
  async submit(@CurrentUser() user: AuthUser, @Body() dto: SubmitProfessionalDto) {
    return { profile: await this.professional.submit(user.id, dto) };
  }

  @Delete()
  @HttpCode(204)
  @ApiOperation({ summary: 'Withdraw: delete my professional profile and its documents (the badge goes with it)' })
  @ApiNoContentResponse()
  async withdraw(@CurrentUser() user: AuthUser): Promise<void> {
    await this.professional.withdraw(user.id);
  }

  @Post('documents')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_DOCUMENT_BYTES, files: 1 } }))
  @ApiConsumes('multipart/form-data')
  @ApiBody({ schema: { type: 'object', required: ['file'], properties: { file: { type: 'string', format: 'binary' } } } })
  @ApiOperation({ summary: 'Attach a proof document (PDF/JPG/PNG, max 5 MB, at most 3) while the profile is not verified' })
  @ApiOkResponse({ type: ProfessionalDocumentResponse })
  upload(@CurrentUser() user: AuthUser, @UploadedFile() file: Express.Multer.File | undefined) {
    return this.professional.uploadDocument(user.id, file);
  }

  @Delete('documents/:id')
  @HttpCode(204)
  @ApiOperation({ summary: 'Remove a proof document while the profile is not verified' })
  @ApiNoContentResponse()
  async removeDocument(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string): Promise<void> {
    await this.professional.removeDocument(user.id, id);
  }

  @Get('documents/:id/link')
  @ApiOperation({ summary: 'A 5-minute link to one of my proof documents' })
  @ApiOkResponse({ type: ProfessionalDocumentLinkResponse })
  link(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.professional.ownDocumentLink(user.id, id);
  }
}
