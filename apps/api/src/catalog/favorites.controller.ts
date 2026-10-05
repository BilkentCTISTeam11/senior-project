import { Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiCreatedResponse, ApiDefaultResponse, ApiNoContentResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { type AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { CustomerOnly } from '../common/decorators/roles.decorator';
import { ApiErrorDto } from '../common/dto/api-error.response';
import { FavoriteAddedResponse } from './dto/favorite.response';
import { ProductCardResponse } from './dto/product.response';
import { FavoritesService } from './favorites.service';

/** End-user saved products (heart icon). Any authenticated role may use it. */
@ApiTags('favorites')
@ApiBearerAuth()
@ApiDefaultResponse({ type: ApiErrorDto })
@CustomerOnly()
@Controller('favorites')
export class FavoritesController {
  constructor(private readonly favorites: FavoritesService) {}

  @Get()
  @ApiOperation({ summary: 'My favorited products, most recently saved first' })
  @ApiOkResponse({ type: ProductCardResponse, isArray: true })
  list(@CurrentUser() user: AuthUser) {
    return this.favorites.list(user.id);
  }

  @Get('ids')
  @ApiOperation({ summary: 'Just the favorited product ids, to mark hearts across the catalog' })
  @ApiOkResponse({ schema: { type: 'array', items: { type: 'string' } } })
  ids(@CurrentUser() user: AuthUser) {
    return this.favorites.ids(user.id);
  }

  @Post(':productId')
  @ApiOperation({ summary: 'Save a product to favorites (idempotent)' })
  @ApiCreatedResponse({ type: FavoriteAddedResponse })
  add(@CurrentUser() user: AuthUser, @Param('productId', ParseUUIDPipe) productId: string) {
    return this.favorites.add(user.id, productId);
  }

  @Delete(':productId')
  @HttpCode(204)
  @ApiOperation({ summary: 'Remove a product from favorites (idempotent)' })
  @ApiNoContentResponse()
  remove(@CurrentUser() user: AuthUser, @Param('productId', ParseUUIDPipe) productId: string) {
    return this.favorites.remove(user.id, productId);
  }
}
