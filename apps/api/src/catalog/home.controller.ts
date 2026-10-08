import { Controller, Get } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Public } from '../common/decorators/public.decorator';
import { HomeService } from './home.service';

/** A13 → Discover: the curated sections the team scheduled, already filtered to what customers may see. */
@ApiTags('catalog')
@Controller('home')
export class HomeController {
  constructor(private readonly home: HomeService) {}

  @Public()
  @Get()
  @ApiOperation({ summary: 'Live home modules in order (hero, featured vendors, picks, new arrivals, rooms)' })
  modules() {
    return this.home.live();
  }
}
