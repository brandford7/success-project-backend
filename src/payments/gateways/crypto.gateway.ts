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
import { NOWPAYMENTS_LIVE_BASE_URL } from './nowpayments-hosts';

interface NowPaymentsInvoice {
  order_id: string;
  payment_status: string;
  price_amount: number;
  price_currency: string;
  /** What the customer was asked to pay / what actually arrived (pay currency). */
  pay_amount?: number;
  actually_paid?: number;
  order_description?: string;
}

@Injectable()
export class CryptoGateway implements IPaymentGateway {
  private readonly logger = new Logger(CryptoGateway.name);
  private readonly minPaymentUsd = 5;

  constructor(
    private readonly config: AppConfigService,
    private readonly httpService: HttpService,
    private readonly usersService: UsersService,
  ) {}

  /** Live by default; the sandbox when NOWPAYMENTS_BASE_URL selects it (validated allowlist). */
  private get baseUrl(): string {
    return this.config.nowPayments.baseUrl ?? NOWPAYMENTS_LIVE_BASE_URL;
  }

  private requireConfig() {
    const { apiKey, ipnSecret } = this.config.nowPayments;
    if (!apiKey || !ipnSecret) {
      throw new BadRequestException('Crypto payments are not configured');
    }
    return { apiKey, ipnSecret };
  }

  async initialize(
    request: PaymentInitializeRequest,
  ): Promise<PaymentInitializeResponse> {
    const { apiKey } = this.requireConfig();
    const user = await this.usersService.findById(request.userId);

    // Two paths, both invoiced in USD:
    //  - USD: the plan's own USD price (any visitor currency other than GHS
    //    pays crypto at the USD price list), charged as is;
    //  - GHS: the GHS price converted at today's rate (the original path).
    const currency = request.price.currency.toUpperCase();
    let amountInUsd: number;
    if (currency === 'USD') {
      amountInUsd = request.price.amountMinor / 100;
      if (amountInUsd < this.minPaymentUsd) {
        throw new BadRequestException(
          `NOWPayments minimum is $${this.minPaymentUsd} USD. This plan ` +
            `costs $${amountInUsd}, below the minimum.`,
        );
      }
    } else if (currency === 'GHS') {
      const amountInCedis = request.price.amountMinor / 100;
      amountInUsd = await this.convertGhsToUsd(amountInCedis);
      if (amountInUsd < this.minPaymentUsd) {
        throw new BadRequestException(
          `NOWPayments minimum is $${this.minPaymentUsd} USD. This plan ` +
            `(GHS ${amountInCedis}) converts to $${amountInUsd}, below the minimum.`,
        );
      }
    } else {
      throw new BadRequestException(
        'Crypto checkout charges a USD price, or converts a GHS price',
      );
    }

    const payload = {
      price_amount: amountInUsd,
      price_currency: 'usd',
      pay_currency: 'usdttrc20',
      order_id: request.reference,
      order_description: JSON.stringify({
        userId: user.id,
        planCode: request.plan.code,
      }),
      ipn_callback_url: `${this.config.backendUrl}/api/payments/webhook/crypto`,
      success_url: `${this.config.frontendUrl}/vip/callback?gateway=crypto&reference=${request.reference}`,
      cancel_url: `${this.config.frontendUrl}/vip/pricing`,
    };

    try {
      const response = await firstValueFrom(
        this.httpService.post<{ invoice_url: string }>(
          `${this.baseUrl}/invoice`,
          payload,
          {
            headers: { 'x-api-key': apiKey },
          },
        ),
      );

      return {
        authorizationUrl: response.data.invoice_url,
        reference: request.reference,
        gateway: PaymentGateway.CRYPTO,
        // Fixed now, at the exchange rate used for this invoice — verification
        // compares against this stored figure, not a value recomputed later.
        expectedAmountMinor: Math.round(amountInUsd * 100),
        expectedCurrency: 'USD',
      };
    } catch (error: unknown) {
      this.logger.error('NOWPayments initialization error', toLogSafe(error));
      throw new BadRequestException('Failed to initialize crypto payment');
    }
  }

  private async convertGhsToUsd(amountInCedis: number): Promise<number> {
    try {
      const response = await firstValueFrom(
        this.httpService.get<{ rates: { USD: number } }>(
          'https://api.exchangerate-api.com/v4/latest/GHS',
          {
            timeout: 5000,
          },
        ),
      );
      const rate = response.data.rates.USD;
      return Math.round(amountInCedis * rate * 100) / 100;
    } catch {
      // Conservative fallback so an exchange-rate API outage doesn't block
      // checkout entirely; real rate is re-checked on the next successful call.
      const fallbackRate = 0.07;
      this.logger.warn(
        `Exchange rate lookup failed; using fallback rate ${fallbackRate}`,
      );
      return Math.round(amountInCedis * fallbackRate * 100) / 100;
    }
  }

  /**
   * Crypto is WEBHOOK-DRIVEN. There is no safe polling path: NOWPayments'
   * payment-status API is keyed by *payment id* (created when the customer
   * actually pays), which we never learn until the IPN arrives; the invoice
   * endpoint is not a payment-status endpoint and is keyed differently from
   * our `order_id`. So this never calls NOWPayments and never activates.
   * `PaymentsService.verifyPayment` answers `verified:true` from the ledger
   * once the signed IPN has activated the subscription; until then the client
   * should poll `GET /subscriptions/me`.
   */
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- signature required by IPaymentGateway
  verify(_reference: string): Promise<PaymentVerifyResult> {
    return Promise.resolve({
      verified: false,
      message:
        'Crypto payments are confirmed automatically by the payment network ' +
        '(usually within a few minutes). Poll GET /api/subscriptions/me ' +
        'to see when your VIP access is active.',
    });
  }

  // eslint-disable-next-line @typescript-eslint/require-await -- async by interface contract
  async handleWebhook(
    rawBody: Buffer,
    signature: string | undefined,
  ): Promise<VerifiedPaymentFacts | null> {
    const { ipnSecret } = this.requireConfig();

    if (!signature) {
      throw new BadRequestException('Missing NOWPayments IPN signature');
    }

    const parsed = JSON.parse(rawBody.toString('utf8')) as NowPaymentsInvoice;

    // NOWPayments' IPN spec signs the HMAC-SHA512 of the JSON-serialised
    // payload with its object keys sorted — not the raw bytes as received —
    // so the signature must be recomputed from the parsed-then-resorted
    // object rather than the buffer directly.
    const sorted = sortObjectKeys(parsed);
    const expected = createHmac('sha512', ipnSecret)
      .update(JSON.stringify(sorted))
      .digest('hex');

    if (!safeEqualHex(expected, signature)) {
      this.logger.warn('Rejected NOWPayments webhook: signature mismatch');
      throw new BadRequestException('Invalid IPN signature');
    }

    if (!['finished'].includes(parsed.payment_status)) {
      return null;
    }

    return this.toFacts(parsed);
  }

  private toFacts(invoice: NowPaymentsInvoice): VerifiedPaymentFacts {
    // `price_amount` is the invoice PRICE, not what was paid. If the IPN
    // reports both the amount requested and the amount received and the
    // customer under-paid, scale the paid amount down proportionally so the
    // activation layer's exact amount check fails (ledger -> FAILED) instead
    // of granting full VIP for a partial payment.
    const requested = Number(invoice.pay_amount);
    const received = Number(invoice.actually_paid);
    const underpaid =
      Number.isFinite(requested) &&
      Number.isFinite(received) &&
      requested > 0 &&
      received < requested;
    const priceMinor = Math.round(invoice.price_amount * 100);

    return {
      gateway: PaymentGateway.CRYPTO,
      gatewayReference: invoice.order_id,
      // Compared (exactly) with the USD amount fixed at checkout.
      paidAmountMinor: underpaid
        ? Math.floor((priceMinor * received) / requested)
        : priceMinor,
      currency: invoice.price_currency.toUpperCase(),
      gatewayMetadata: invoice as unknown as Record<string, unknown>,
    };
  }
}

function sortObjectKeys(obj: unknown): unknown {
  if (Array.isArray(obj)) return obj.map(sortObjectKeys);
  if (obj !== null && typeof obj === 'object') {
    return Object.keys(obj)
      .sort()
      .reduce((acc: Record<string, unknown>, key) => {
        acc[key] = sortObjectKeys((obj as Record<string, unknown>)[key]);
        return acc;
      }, {});
  }
  return obj;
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
