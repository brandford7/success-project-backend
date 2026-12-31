import {
  BadRequestException,
  NotFoundException,
  ServiceUnavailableException,
  ForbiddenException,
  Injectable,
  Logger,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import { KoraGateway } from './gateways/kora.gateway';
import { CryptoGateway } from './gateways/crypto.gateway';
import { PaymentGateway } from './enums/payment-gateway.enum';
import { PaystackGateway } from './gateways/paystack.gateway';
import { IPaymentGateway } from './interfaces/payment-gateway.interface';
import { SubscriptionsService } from '../subscriptions/subscriptions.service';
import { TransactionStatus } from '../subscriptions/entities/transaction.entity';
import { PricingService } from '../subscriptions/pricing.service';

@Injectable()
export class PaymentsService {
  private readonly logger = new Logger(PaymentsService.name);

  constructor(
    private readonly paystackGateway: PaystackGateway,
    private readonly koraGateway: KoraGateway,
    private readonly cryptoGateway: CryptoGateway,
    private readonly subscriptionsService: SubscriptionsService,
    private readonly pricing: PricingService,
  ) {}

  /**
   * Starts a checkout. The caller picks a plan, a currency (default GHS) and
   * a gateway; the price comes from plan_prices server-side, and a currency
   * the admin has not switched on for that gateway is refused
   * (PricingService.quote). Never an amount from the client.
   */
  async initializePayment(
    userId: string,
    planCode: string,
    gateway: PaymentGateway,
    options?: { email?: string; phoneNumber?: string; currency?: string },
  ) {
    const gatewayInstance = this.getGatewayInstance(gateway);
    const { plan, charge } = await this.pricing.quote(
      planCode,
      options?.currency,
      gateway,
    );
    const reference = `${gateway}_${Date.now()}_${randomUUID().slice(0, 8)}`;

    this.logger.log(
      `Initializing ${gateway} payment for user ${userId}, plan ${plan.code}, ${charge.chargeCurrency}`,
    );

    let result: Awaited<ReturnType<IPaymentGateway['initialize']>>;
    try {
      result = await gatewayInstance.initialize({
        userId,
        plan,
        price: {
          amountMinor: charge.chargeAmountMinor,
          currency: charge.chargeCurrency,
        },
        reference,
        email: options?.email,
        phoneNumber: options?.phoneNumber,
      });
    } catch (error: unknown) {
      // The attempt is kept as a FAILED ledger row (amount and currency as
      // quoted) so support can see what was tried. Never grants anything:
      // activation needs a PENDING/SUCCEEDED row for a gateway reference.
      await this.subscriptionsService
        .recordFailedCheckout(
          userId,
          plan,
          gateway,
          reference,
          charge.chargeAmountMinor,
          charge.chargeCurrency,
          error instanceof Error ? error.message : 'Checkout did not start',
        )
        .catch((e: unknown) =>
          this.logger.warn(
            `Could not record failed checkout ${reference}: ${e instanceof Error ? e.message : String(e)}`,
          ),
        );
      throw error;
    }

    // The pending ledger row is the idempotency anchor for verify/webhook —
    // created only after the gateway has committed to a reference and a
    // fixed expected amount, so both paths agree on what "correct" looks like.
    await this.subscriptionsService.createPendingTransaction(
      userId,
      plan,
      gateway,
      result.reference,
      result.expectedAmountMinor,
      result.expectedCurrency,
    );

    return result;
  }

  /**
   * Polling verification path (the user's browser calling back after
   * checkout). Confirms the transaction belongs to the calling user before
   * doing anything — without that check, any authenticated user could poll
   * an arbitrary reference and trigger activation for someone else's pending
   * payment.
   */
  async verifyPayment(
    userId: string,
    reference: string,
    gateway: PaymentGateway,
  ) {
    const tx = await this.subscriptionsService.getTransactionByReference(
      gateway,
      reference,
    );

    if (!tx) {
      throw new BadRequestException('Unknown payment reference');
    }
    if (tx.userId !== userId) {
      throw new ForbiddenException(
        'This payment reference does not belong to you',
      );
    }

    // Already activated (typically by the signed webhook): answer from the
    // ledger without calling the gateway again. Idempotent and the only way
    // crypto (webhook-driven) can ever report success here.
    if (tx.status === TransactionStatus.SUCCEEDED && tx.subscriptionId) {
      const subscription = await this.subscriptionsService.getSubscriptionById(
        tx.subscriptionId,
      );
      return {
        verified: true,
        message: 'Payment verified and VIP access granted',
        subscription,
      };
    }

    const gatewayInstance = this.getGatewayInstance(gateway);
    const result = await gatewayInstance.verify(reference);

    if (!result.verified || !result.facts) {
      return { verified: false, message: result.message };
    }

    const subscription = await this.subscriptionsService.activateFromPayment(
      result.facts,
    );

    return {
      verified: true,
      message: 'Payment verified and VIP access granted',
      subscription,
    };
  }

  /**
   * Webhook entry point. Signature verification happens inside the gateway
   * (against the raw, unparsed body — see main.ts), so by the time
   * `activateFromPayment` runs, the facts are known to have come from the
   * gateway itself, not from an unauthenticated caller.
   */
  async handleWebhook(
    gateway: PaymentGateway,
    rawBody: Buffer,
    signature: string | undefined,
  ): Promise<void> {
    const gatewayInstance = this.getGatewayInstance(gateway);
    const facts = await gatewayInstance.handleWebhook(rawBody, signature);

    if (!facts) {
      // Not a successful-charge event (e.g. charge.failed) — nothing to do.
      return;
    }

    try {
      await this.subscriptionsService.activateFromPayment(facts);
    } catch (error: unknown) {
      if (
        error instanceof NotFoundException ||
        error instanceof BadRequestException
      ) {
        // PERMANENT: unknown reference, or amount/currency mismatch (the
        // ledger row is already committed as FAILED). Retrying can never
        // succeed, so acknowledge with 200 rather than inviting a retry storm.
        this.logger.error(
          `Rejected ${gateway} webhook for ${facts.gatewayReference}: ${error.message}`,
        );
        return;
      }
      // TRANSIENT (DB down, deadlock/serialization failure, timeout, bug):
      // the customer may have PAID and not been activated. Answer 5xx so the
      // gateway redelivers. Safe to repeat: activation is idempotent on
      // (gateway, gatewayReference) and runs under a row lock.
      this.logger.error(
        `Transient failure activating ${gateway} payment ${facts.gatewayReference}; asking the gateway to retry`,
        error instanceof Error ? error.stack : String(error),
      );
      throw new ServiceUnavailableException('Temporary error, please retry');
    }
  }

  private getGatewayInstance(gateway: PaymentGateway): IPaymentGateway {
    switch (gateway) {
      case PaymentGateway.PAYSTACK:
        return this.paystackGateway;
      case PaymentGateway.KORA:
        return this.koraGateway;
      case PaymentGateway.CRYPTO:
        return this.cryptoGateway;
      default:
        throw new BadRequestException(
          `Unsupported payment gateway: ${gateway}`,
        );
    }
  }
}
