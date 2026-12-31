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

interface KoraChargeData {
  reference: string;
  status: string;
  amount: number;
  currency: string;
  customer?: { email?: string };
  metadata?: { userId?: string };
}

@Injectable()
export class KoraGateway implements IPaymentGateway {
  private readonly logger = new Logger(KoraGateway.name);
  private readonly baseUrl = 'https://api.korapay.com/merchant/api/v1';

  constructor(
    private readonly config: AppConfigService,
    private readonly httpService: HttpService,
    private readonly usersService: UsersService,
  ) {}

  private requireConfig() {
    // Korapay signs webhooks with the account SECRET KEY (there is no
    // separate webhook secret), so KORA_SECRET_KEY is all that is needed.
    const { secretKey } = this.config.kora;
    if (!secretKey) {
      throw new BadRequestException('Korapay is not configured');
    }
    return { secretKey };
  }

  async initialize(
    request: PaymentInitializeRequest,
  ): Promise<PaymentInitializeResponse> {
    const { secretKey } = this.requireConfig();
    const user = await this.usersService.findById(request.userId);

    const payload = {
      reference: request.reference,
      amount: request.price.amountMinor / 100,
      currency: request.price.currency,
      redirect_url: `${this.config.frontendUrl}/vip/callback?gateway=kora`,
      notification_url: `${this.config.backendUrl}/api/payments/webhook/kora`,
      merchant_bears_cost: true,
      customer: {
        name: user.email || user.phoneNumber || 'Customer',
        email:
          user.email || `${user.phoneNumber ?? user.id}@placeholder.invalid`,
      },
      metadata: { userId: user.id, planCode: request.plan.code },
      narration: `VIP Subscription — ${request.plan.name}`,
    };

    try {
      const response = await firstValueFrom(
        this.httpService.post<{ data: { checkout_url: string } }>(
          `${this.baseUrl}/charges/initialize`,
          payload,
          {
            headers: { Authorization: `Bearer ${secretKey}` },
          },
        ),
      );

      return {
        authorizationUrl: response.data.data.checkout_url,
        reference: request.reference,
        gateway: PaymentGateway.KORA,
        expectedAmountMinor: request.price.amountMinor,
        expectedCurrency: request.price.currency,
      };
    } catch (error: unknown) {
      this.logger.error('Kora initialization error', toLogSafe(error));
      throw new BadRequestException('Failed to initialize Kora payment');
    }
  }

  async verify(reference: string): Promise<PaymentVerifyResult> {
    const { secretKey } = this.requireConfig();

    try {
      const response = await firstValueFrom(
        this.httpService.get<{ data: KoraChargeData }>(
          `${this.baseUrl}/charges/${encodeURIComponent(reference)}`,
          { headers: { Authorization: `Bearer ${secretKey}` } },
        ),
      );

      const data = response.data.data;

      if (data.status !== 'success') {
        return { verified: false, message: `Payment status: ${data.status}` };
      }

      return {
        verified: true,
        message: 'Payment verified',
        facts: this.toFacts(data),
      };
    } catch (error: unknown) {
      this.logger.error('Kora verification error', toLogSafe(error));
      throw new BadRequestException('Failed to verify Kora payment');
    }
  }

  // eslint-disable-next-line @typescript-eslint/require-await -- async by interface contract
  async handleWebhook(
    rawBody: Buffer,
    signature: string | undefined,
  ): Promise<VerifiedPaymentFacts | null> {
    const { secretKey } = this.requireConfig();

    if (!signature) {
      throw new BadRequestException('Missing Korapay signature');
    }

    let payload: { event?: string; data?: KoraChargeData };
    try {
      payload = JSON.parse(rawBody.toString('utf8')) as typeof payload;
    } catch {
      throw new BadRequestException('Invalid webhook payload');
    }
    if (
      !payload ||
      typeof payload !== 'object' ||
      !payload.data ||
      typeof payload.data !== 'object'
    ) {
      throw new BadRequestException('Invalid webhook payload');
    }

    // Per https://developers.korapay.com/docs/webhooks, `x-korapay-signature`
    // is the hex HMAC-SHA256 of ONLY the `data` object, keyed with the Korapay
    // SECRET KEY, computed over `JSON.stringify(body.data)`. It is NOT a hash
    // of the whole body.
    //
    // Precision caveat: we re-serialise the PARSED data object, exactly like
    // Korapay's reference sample. That reproduces the signed bytes only while
    // JSON.stringify(JSON.parse(x)) round-trips (key order is preserved; numbers
    // are re-printed in their shortest form, so a wire value such as 10.50 or
    // 1e2 would be re-printed as 10.5 / 100 and would NOT verify). Korapay
    // serialises with the same rules, so ordinary payloads verify; if a genuine
    // webhook ever fails for this reason it is rejected (fail closed), never
    // accepted.
    const expected = createHmac('sha256', secretKey)
      .update(JSON.stringify(payload.data))
      .digest('hex');

    if (!safeEqualHex(expected, signature)) {
      this.logger.warn('Rejected Korapay webhook: signature mismatch');
      throw new BadRequestException('Invalid webhook signature');
    }

    if (payload.event !== 'charge.success') {
      return null;
    }

    return this.toFacts(payload.data);
  }

  private toFacts(data: KoraChargeData): VerifiedPaymentFacts {
    return {
      gateway: PaymentGateway.KORA,
      gatewayReference: data.reference,
      // Kora quotes amounts in major units; the ledger stores minor units.
      paidAmountMinor: Math.round(data.amount * 100),
      currency: data.currency ?? 'GHS',
      gatewayCustomerId: data.customer?.email ?? null,
      gatewayMetadata: data as unknown as Record<string, unknown>,
    };
  }
}

function safeEqualHex(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'hex');
  const bufB = Buffer.from(b, 'hex');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

function toLogSafe(error: unknown): unknown {
  if (error && typeof error === 'object' && 'response' in error) {
    const resp = (error as { response?: { data?: unknown; status?: number } })
      .response;
    return { status: resp?.status, data: resp?.data };
  }
  return error instanceof Error ? error.message : error;
}
