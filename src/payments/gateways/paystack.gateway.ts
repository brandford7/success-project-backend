import { Injectable, BadRequestException, Logger } from '@nestjs/common';
import { HttpService } from '@nestjs/axios';
import { firstValueFrom } from 'rxjs';
import { createHmac, timingSafeEqual } from 'crypto';
import { AppConfigService } from '../../config/app-config.service';
import { UsersService } from '../../users/users.service';
import {
  IPaymentGateway,
  PaymentInitializeRequest,
  PaymentInitializeResponse,
  PaymentVerifyResult,
} from '../interfaces/payment-gateway.interface';
import { VerifiedPaymentFacts } from '../../subscriptions/subscriptions.service';
import { PaymentGateway } from '../enums/payment-gateway.enum';

interface PaystackInitializeResponse {
  status: boolean;
  data: { authorization_url: string; reference: string };
}

interface PaystackVerifyResponse {
  status: boolean;
  data: {
    status: string;
    reference: string;
    amount: number;
    currency: string;
    customer?: { customer_code?: string };
    metadata?: { userId?: string };
  };
}

@Injectable()
export class PaystackGateway implements IPaymentGateway {
  private readonly logger = new Logger(PaystackGateway.name);
  private readonly baseUrl = 'https://api.paystack.co';

  constructor(
    private readonly config: AppConfigService,
    private readonly httpService: HttpService,
    private readonly usersService: UsersService,
  ) {}

  private requireConfig() {
    const { secretKey, webhookSecret } = this.config.paystack;
    if (!secretKey || !webhookSecret) {
      throw new BadRequestException('Paystack is not configured');
    }
    return { secretKey, webhookSecret };
  }

  async initialize(
    request: PaymentInitializeRequest,
  ): Promise<PaymentInitializeResponse> {
    const { secretKey } = this.requireConfig();
    const user = await this.usersService.findById(request.userId);

    // Amount and currency come only from the plan fixed server-side at
    // checkout time — never from the request body.
    const payload = {
      email:
        request.email ??
        user.email ??
        `${user.phoneNumber ?? user.id}@placeholder.invalid`,
      amount: request.price.amountMinor,
      currency: request.price.currency,
      reference: request.reference,
      callback_url: `${this.config.frontendUrl}/vip/callback?gateway=paystack`,
      metadata: { userId: user.id, planCode: request.plan.code },
    };

    try {
      const response = await firstValueFrom(
        this.httpService.post<PaystackInitializeResponse>(
          `${this.baseUrl}/transaction/initialize`,
          payload,
          { headers: { Authorization: `Bearer ${secretKey}` } },
        ),
      );

      return {
        authorizationUrl: response.data.data.authorization_url,
        reference: response.data.data.reference,
        gateway: PaymentGateway.PAYSTACK,
        expectedAmountMinor: request.price.amountMinor,
        expectedCurrency: request.price.currency,
      };
    } catch (error: unknown) {
      this.logger.error('Paystack initialization error', toLogSafe(error));
      throw new BadRequestException('Failed to initialize Paystack payment');
    }
  }

  async verify(reference: string): Promise<PaymentVerifyResult> {
    const { secretKey } = this.requireConfig();

    try {
      const response = await firstValueFrom(
        this.httpService.get<PaystackVerifyResponse>(
          `${this.baseUrl}/transaction/verify/${encodeURIComponent(reference)}`,
          { headers: { Authorization: `Bearer ${secretKey}` } },
        ),
      );

      const { data } = response.data;

      if (data.status !== 'success') {
        return { verified: false, message: `Payment status: ${data.status}` };
      }

      return {
        verified: true,
        message: 'Payment verified',
        facts: this.toFacts(data),
      };
    } catch (error: unknown) {
      this.logger.error('Paystack verification error', toLogSafe(error));
      throw new BadRequestException('Failed to verify Paystack payment');
    }
  }

  // eslint-disable-next-line @typescript-eslint/require-await -- async by interface contract
  async handleWebhook(
    rawBody: Buffer,
    signature: string | undefined,
  ): Promise<VerifiedPaymentFacts | null> {
    const { webhookSecret } = this.requireConfig();

    if (!signature) {
      throw new BadRequestException('Missing Paystack signature');
    }

    // HMAC-SHA512 of the exact raw bytes Paystack sent — this is why
    // `rawBody` is captured in main.ts instead of re-serialising req.body.
    const expected = createHmac('sha512', webhookSecret)
      .update(rawBody)
      .digest('hex');

    if (!safeEqualHex(expected, signature)) {
      this.logger.warn('Rejected Paystack webhook: signature mismatch');
      throw new BadRequestException('Invalid webhook signature');
    }

    const payload = JSON.parse(rawBody.toString('utf8')) as {
      event: string;
      data: PaystackVerifyResponse['data'];
    };

    if (payload.event !== 'charge.success') {
      return null;
    }

    return this.toFacts(payload.data);
  }

  private toFacts(data: PaystackVerifyResponse['data']): VerifiedPaymentFacts {
    return {
      gateway: PaymentGateway.PAYSTACK,
      gatewayReference: data.reference,
      paidAmountMinor: data.amount,
      currency: data.currency ?? 'GHS',
      gatewayCustomerId: data.customer?.customer_code ?? null,
      gatewayMetadata: data,
    };
  }
}

function safeEqualHex(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'hex');
  const bufB = Buffer.from(b, 'hex');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

/** Strips anything that could be a card/payment-instrument field before logging. */
function toLogSafe(error: unknown): unknown {
  if (error && typeof error === 'object' && 'response' in error) {
    const resp = (error as { response?: { data?: unknown; status?: number } })
      .response;
    return { status: resp?.status, data: resp?.data };
  }
  return error instanceof Error ? error.message : error;
}
