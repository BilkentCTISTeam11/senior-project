import { Module } from '@nestjs/common';
import { CategoriesController } from './categories.controller';
import { FavoritesController } from './favorites.controller';
import { FavoritesService } from './favorites.service';
import { ProductsController } from './products.controller';
import { ProductsService } from './products.service';
import { VendorSurfaceTexturesController } from './vendor-surface-textures.controller';
import { VendorProductsController } from './vendor-products.controller';
import { VendorsPublicController } from './vendors-public.controller';

@Module({
  controllers: [
    CategoriesController,
    ProductsController,
    VendorsPublicController,
    VendorProductsController,
    VendorSurfaceTexturesController,
    FavoritesController,
  ],
  providers: [ProductsService, FavoritesService],
  exports: [ProductsService],
})
export class CatalogModule {}
