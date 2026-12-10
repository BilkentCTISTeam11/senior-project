import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  UploadedFiles,
  UseInterceptors,
} from '@nestjs/common';
import { FileFieldsInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiConsumes, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { type AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { CustomerOnly } from '../common/decorators/roles.decorator';
import {
  DesignBakesService,
  MAX_BAKE_FILE_BYTES,
  type DesignBakeFiles,
  type DesignBakeResponse,
} from './design-bakes.service';

@ApiTags('designs')
@ApiBearerAuth()
@CustomerOnly()
@Controller('designs/:id/bakes')
export class DesignBakesController {
  constructor(private readonly bakes: DesignBakesService) {}

  @Get()
  @ApiOperation({ summary: 'S7-03 (Işık-3): List stored client-baked lightmaps for a design and plan limits' })
  list(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.bakes.list(user.id, id);
  }

  @Post()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @UseInterceptors(
    FileFieldsInterceptor(
      [
        { name: 'dayShell', maxCount: 1 },
        { name: 'nightShell', maxCount: 1 },
        { name: 'dayItems', maxCount: 1 },
        { name: 'nightItems', maxCount: 1 },
      ],
      { limits: { fileSize: MAX_BAKE_FILE_BYTES, files: 4 } },
    ),
  )
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'S7-03 (Işık-3): Upload client-baked day/night WebP lightmaps (zero credits, plan-bounded)' })
  upload(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body('meta') meta: unknown,
    @UploadedFiles() files: DesignBakeFiles,
  ): Promise<DesignBakeResponse> {
    return this.bakes.upload(user.id, id, meta, files ?? {});
  }

  @Delete(':bakeId')
  @HttpCode(204)
  @ApiOperation({ summary: 'S7-03 (Işık-3): Delete a stored lightmap bake and its S3/R2 assets' })
  remove(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('bakeId', ParseUUIDPipe) bakeId: string,
  ): Promise<void> {
    return this.bakes.remove(user.id, id, bakeId);
  }
}
