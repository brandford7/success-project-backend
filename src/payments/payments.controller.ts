import {
  Controller,
  Post,
  Get,
  Body,
  Query,
  Headers,
  UseGuards,
  Param,
  BadRequestException,
  Req,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { PaymentsService } from './payments.service';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { User } from '../users/entities/user.entity';
import { PaymentGateway } from './enums/payment-gateway.enum';
import { Public } from '../common/decorators/public.decorator';
import { AppConfigService } from '../config/app-config.service';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { InitializePaymentDto } from './dto/initialize-payment.dto';
import { VerifyPaymentDto } from './dto/verify-payment.dto';
import { ApiCreatedResponse, ApiOkResponse } from '@nestjs/swagger';
import {
  PaymentConfigDto,
  InitializePaymentResponseDto,
  VerifyPaymentResponseDto,
  WebhookAckDto,
} from '../common/dto/response-schemas.dto';

/** Request shape augmented with the raw-body buffer main.ts stashes for webhook routes. */
interface RawBodyRequest extends Request {
  rawBody?: Buffer;
}

@ApiTags('payments')
@Controller('payments')
export class PaymentsController {
  constructor(
    private readonly paymentsService: PaymentsService,
    private readonly config: AppConfigService,
  ) {}

  @Get('config')
  @Public()
  @ApiOperation({
    summary: 'Public gateway keys for client-side checkout widgets',
  })
  @ApiOkResponse({ type: PaymentConfigDto })
  getPaymentConfig() {
    // KORA_ENCRYPTION_KEY is deliberately absent — that key is for
    // server-side charge encryption and must never reach a client.
    return {
      paystack: { publicKey: this.config.paystack.publicKey ?? null },
      kora: { publicKey: this.config.kora.publicKey ?? null },
      crypto: { publicKey: this.config.nowPayments.publicKey ?? null },
    };
  }

  @Post('initialize')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('access-token')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({ summary: 'Start a checkout for a plan + gateway' })
  @ApiCreatedResponse({ type: InitializePaymentResponseDto })
  async initializePayment(
    @CurrentUser() user: User,
    @Body() body: InitializePaymentDto,
  ) {
    return this.paymentsService.initializePayment(
      user.id,
      body.planCode,
      body.gateway,
      {
        email: body.email ?? user.email ?? undefined,
        phoneNumber: body.phoneNumber,
        currency: body.currency,
      },
    );
  }

  @Get('verify')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('access-token')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @ApiOperation({ summary: 'Poll whether a checkout succeeded' })
  @ApiOkResponse({ type: VerifyPaymentResponseDto })
  async verifyPayment(
    @CurrentUser() user: User,
    @Query() query: VerifyPaymentDto,
  ) {
    return this.paymentsService.verifyPayment(
      user.id,
      query.reference,
      query.gateway,
    );
  }

  @Post('webhook/:gateway')
  @Public()
  @HttpCode(HttpStatus.OK)
  // Gateways retry aggressively on failure; this keeps a misbehaving sender
  // from being able to use the webhook route itself as a flood vector.
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @ApiOperation({
    summary: 'Gateway webhook (signature-verified, not for browser use)',
  })
  @ApiOkResponse({ type: WebhookAckDto })
  async handleWebhook(
    @Param('gateway') gateway: string,
    @Req() req: RawBodyRequest,
    @Headers('x-paystack-signature') paystackSignature?: string,
    @Headers('x-korapay-signature') koraSignature?: string,
    @Headers('x-nowpayments-sig') cryptoSignature?: string,
  ) {
    if (!Object.values(PaymentGateway).includes(gateway as PaymentGateway)) {
      throw new BadRequestException(`Invalid payment gateway: ${gateway}`);
    }

    if (!req.rawBody) {
      // Should be unreachable given main.ts's capture rule, but fail loudly
      // rather than silently skipping signature verification.
      throw new BadRequestException('Raw request body unavailable');
    }

    const signature = paystackSignature || koraSignature || cryptoSignature;

    await this.paymentsService.handleWebhook(
      gateway as PaymentGateway,
      req.rawBody,
      signature,
    );

    return { status: 'success' };
  }
}
