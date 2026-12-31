import { Body, Controller, Get, Put } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Roles } from '../common/decorators/roles.decorator';
import { PricingService } from './pricing.service';
import {
  SetCurrencyGatewayDto,
  SetPlanPriceDto,
} from './dto/admin-pricing.dto';

/**
 * VIP prices per currency and the currency x gateway switches (global
 * JwtAuthGuard + RolesGuard). @Roles on the class and on every handler.
 */
@ApiTags('admin')
@ApiBearerAuth('access-token')
@Roles('admin')
@Controller('admin/pricing')
export class AdminPricingController {
  constructor(private readonly pricing: PricingService) {}

  @Get()
  @Roles('admin')
  @ApiOperation({
    summary: '[admin] Plan prices per currency and the gateway matrix',
  })
  overview() {
    return this.pricing.adminOverview();
  }

  @Put('prices')
  @Roles('admin')
  @ApiOperation({ summary: '[admin] Set one plan price or its active flag' })
  setPrice(@Body() dto: SetPlanPriceDto) {
    return this.pricing.setPrice(dto);
  }

  @Put('gateways')
  @Roles('admin')
  @ApiOperation({
    summary: '[admin] Switch one currency on or off for one gateway',
  })
  setGateway(@Body() dto: SetCurrencyGatewayDto) {
    return this.pricing.setGateway(dto);
  }
}
