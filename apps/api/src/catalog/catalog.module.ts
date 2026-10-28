import { Module } from '@nestjs/common';
import { CategoriesController } from './categories.controller';
import { CreditsController } from './credits.controller';
import { CreditsService } from './credits.service';
import { FavoritesController } from './favorites.controller';
import { FavoritesService } from './favorites.service';
import { HomeController } from './home.controller';
import { HomeService } from './home.service';
import { ProductsController } from './products.controller';
import { ProductsService } from './products.service';
import { SurfaceProductsService } from './surface-products.service';
import { VendorProductsController } from './vendor-products.controller';
import { VendorSurfaceProductsController } from './vendor-surface-products.controller';
import { VendorsPublicController } from './vendors-public.controller';

@Module({
  controllers: [
    CategoriesController,
    ProductsController,
    CreditsController,
    VendorsPublicController,
    VendorProductsController,
    VendorSurfaceProductsController,
    FavoritesController,
    HomeController,
  ],
  providers: [ProductsService, CreditsService, FavoritesService, HomeService, SurfaceProductsService],
  exports: [ProductsService, HomeService, SurfaceProductsService],
})
export class CatalogModule {}
