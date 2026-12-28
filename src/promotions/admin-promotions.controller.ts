import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Throttle } from '@nestjs/throttler';
import {
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { Roles } from '../common/decorators/roles.decorator';
import { PromotionsService, type UploadedLogo } from './promotions.service';
import {
  CreatePartnerDto,
  PromoStatsQueryDto,
  ReorderPartnersDto,
  UpdatePartnerDto,
  UpdatePromoSettingsDto,
} from './promotions.dto';
import { LOGO_MAX_BYTES } from './promotions.constants';

/**
 * Partner promotions admin (global JwtAuthGuard + RolesGuard). @Roles is set
 * on every handler as well as the class (belt and braces).
 */
@ApiTags('admin')
@ApiBearerAuth('access-token')
@Roles('admin')
@Controller('admin/promotions')
export class AdminPromotionsController {
  constructor(private readonly svc: PromotionsService) {}

  @Get()
  @Roles('admin')
  @ApiOperation({ summary: '[admin] All partners, in display order' })
  list() {
    return this.svc.adminList();
  }

  // Static paths are declared before ":id" so they never match as an id.
  @Get('settings')
  @Roles('admin')
  @ApiOperation({ summary: '[admin] Promotion settings' })
  getSettings() {
    return this.svc.getSettings();
  }

  @Patch('settings')
  @Roles('admin')
  @ApiOperation({ summary: '[admin] Update promotion settings' })
  updateSettings(@Body() dto: UpdatePromoSettingsDto) {
    return this.svc.updateSettings(dto);
  }

  @Get('stats')
  @Roles('admin')
  @ApiOperation({
    summary: '[admin] Views, clicks and CTR by partner and placement',
  })
  stats(@Query() q: PromoStatsQueryDto) {
    return this.svc.statsReport(q.from, q.to);
  }

  @Post('reorder')
  @Roles('admin')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: '[admin] Set the display order (full id list)' })
  reorder(@Body() dto: ReorderPartnersDto) {
    return this.svc.reorder(dto.ids);
  }

  @Post()
  @Roles('admin')
  @ApiOperation({ summary: '[admin] Create a partner' })
  create(@Body() dto: CreatePartnerDto) {
    return this.svc.create(dto);
  }

  @Patch(':id')
  @Roles('admin')
  @ApiOperation({ summary: '[admin] Update a partner' })
  update(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: UpdatePartnerDto,
  ) {
    return this.svc.update(id, dto);
  }

  @Delete(':id')
  @Roles('admin')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: '[admin] Delete a partner (with its stats)' })
  async remove(@Param('id', new ParseUUIDPipe()) id: string): Promise<void> {
    await this.svc.remove(id);
  }

  @Post(':id/logo')
  @Roles('admin')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @UseInterceptors(
    FileInterceptor('logo', {
      // Memory storage; multer rejects anything over the cap with 413
      // before the service sees it. Type is checked by magic bytes.
      limits: { fileSize: LOGO_MAX_BYTES, files: 1, fields: 0, parts: 1 },
    }),
  )
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      properties: { logo: { type: 'string', format: 'binary' } },
      required: ['logo'],
    },
  })
  @ApiOperation({
    summary: '[admin] Upload a logo (PNG/JPEG/WebP, max 200 KB)',
  })
  uploadLogo(
    @Param('id', new ParseUUIDPipe()) id: string,
    @UploadedFile() file: UploadedLogo | undefined,
  ) {
    return this.svc.setLogo(id, file);
  }

  @Delete(':id/logo')
  @Roles('admin')
  @ApiOperation({ summary: '[admin] Remove the logo' })
  removeLogo(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.svc.removeLogo(id);
  }
}
