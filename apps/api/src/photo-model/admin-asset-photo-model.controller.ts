import { Controller, ForbiddenException, Get, NotFoundException, Param, ParseUUIDPipe, Res, UseFilters } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiProduces, ApiTags } from '@nestjs/swagger';
import { type Response } from 'express';
import { AdminAreas, adminMayWrite, type AdminArea } from '../admin/admin-access';
import { type AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { PrivateImageErrorFilter, sendPrivateImage, sendPrivateModel } from '../common/private-image.response';
import { Role } from '../generated/prisma/client';
import { ThrottlePerUser } from '../rate-limit/per-user-throttle';
import { PhotoModelAdminReview } from './photo-model-admin-review';
import { PHOTO_MODEL_VIEWS } from './storage-keys';

/** The console area whose write right opens the files: who may approve or reject a model (the scan photos' rule). */
const FILE_AREAS: readonly AdminArea[] = ['catalog'];
/** Renders and model files a minute per admin (six renders a version; a page reloaded a few times). */
export const ADMIN_RENDERS_PER_MINUTE = 120;
export const ADMIN_GLBS_PER_MINUTE = 30;

/**
 * OC-10a part 10: the files of the accepted version behind an asset of tier TIER3_PHOTO_MODEL, for the admin who reviews it:
 * its six renders (the worker made them for the vendor; `process-asset` makes no review renders for this tier) and its
 * normalised GLB, through the API, never a storage link. The same role rule and response helpers as a scan's shoot photos
 * (`AdminAssetEvidenceController`): catalog admins, and only the roles that may decide on a model (`adminMayWrite`; the GET
 * applies it itself). No audited first look: a render holds product pixels only (the model's surfaces carry crops of the
 * vendor's photos, which is the very content an approval publishes); D3 keeps the photos themselves from the admin.
 *
 * After the run's purge (its set ended: 30 days, approval, withdrawal; then the grace) every route answers 404; the asset's
 * own copy of the model stays (`previewUrl` of the detail).
 */
@ApiTags('admin')
@ApiBearerAuth()
@Roles(Role.ADMIN)
@AdminAreas('catalog')
@Controller('admin/assets/:id/photo-model')
export class AdminAssetPhotoModelController {
  constructor(private readonly review: PhotoModelAdminReview) {}

  @Get('renders/:view')
  @UseFilters(PrivateImageErrorFilter)
  @ThrottlePerUser(ADMIN_RENDERS_PER_MINUTE, 60_000)
  @ApiProduces('image/png')
  @ApiOperation({
    summary:
      'OC-10a: one of the six renders of the accepted photo-model version behind this asset, as PNG bytes through the API. `Cache-Control: private, no-store`, no ETag, ' +
      'on errors too. 403 PHOTO_MODEL_ROLE_FORBIDDEN for a read-only role (although this is a GET); 404 when the asset was not made by an accept, the view is unknown or ' +
      'the run\'s files are deleted; 503 PHOTO_MODEL_FILE_UNAVAILABLE.',
  })
  @ApiOkResponse({ description: 'The render (PNG, 768 px)', content: { 'image/png': { schema: { type: 'string', format: 'binary' } } } })
  async render(@Param('id', ParseUUIDPipe) id: string, @Param('view') view: string, @CurrentUser() admin: AuthUser, @Res() res: Response): Promise<void> {
    this.assertMayView(admin);
    const known = PHOTO_MODEL_VIEWS.find((name) => name === view);
    if (!known) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Not found.' });
    const file = await this.review.readFile(id, { render: known });
    if (file.contentType !== 'image/png') throw new NotFoundException({ code: 'NOT_FOUND', message: 'Not found.' });
    sendPrivateImage(res, { data: file.data, contentType: file.contentType });
  }

  @Get('glb')
  @UseFilters(PrivateImageErrorFilter)
  @ThrottlePerUser(ADMIN_GLBS_PER_MINUTE, 60_000)
  @ApiProduces('model/gltf-binary')
  @ApiOperation({
    summary:
      'OC-10a: the normalised GLB of the accepted photo-model version behind this asset (the run\'s own file; the asset\'s processed copy is the detail\'s previewUrl). ' +
      'Private, no-store, no ETag. 403 PHOTO_MODEL_ROLE_FORBIDDEN for a read-only role; 404 as the renders; 503 PHOTO_MODEL_FILE_UNAVAILABLE.',
  })
  @ApiOkResponse({ description: 'Binary glTF (at most 6 MiB)', content: { 'model/gltf-binary': { schema: { type: 'string', format: 'binary' } } } })
  async glb(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() admin: AuthUser, @Res() res: Response): Promise<void> {
    this.assertMayView(admin);
    const file = await this.review.readFile(id, 'glb');
    if (file.contentType !== 'model/gltf-binary') throw new NotFoundException({ code: 'NOT_FOUND', message: 'Not found.' });
    sendPrivateModel(res, { data: file.data, contentType: file.contentType });
  }

  private assertMayView(admin: AuthUser): void {
    if (!adminMayWrite(admin.adminRole, FILE_AREAS)) {
      throw new ForbiddenException({ code: 'PHOTO_MODEL_ROLE_FORBIDDEN', message: 'Your admin role cannot open the files of a photo model.' });
    }
  }
}
