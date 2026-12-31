import { Plan } from '../../subscriptions/entities/plan.entity';
import { VerifiedPaymentFacts } from '../../subscriptions/subscriptions.service';

export interface PaymentInitializeRequest {
  userId: string;
  /** The plan being bought (name/code for the gateway's description). */
  plan: Plan;
  /**
   * What to charge, looked up server-side from plan_prices for the chosen
   * currency and gateway (PricingService.quote) — never a client amount.
   * Crypto outside GHS gets the plan's USD price here.
   */
  price: { amountMinor: number; currency: string };
  /** Pre-generated reference, already recorded as a PENDING ledger row. */
  reference: string;
  email?: string;
  phoneNumber?: string;
}

export interface PaymentInitializeResponse {
  authorizationUrl: string;
  reference: string;
  gateway: string;
  /**
   * What this gateway will actually charge, in its own settlement currency
   * and minor units — fixed at this moment (e.g. after an FX conversion) so
   * verification later compares against *this* figure rather than a
   * recomputed one that could drift with exchange rates between checkout
   * and settlement.
   */
  expectedAmountMinor: number;
  expectedCurrency: string;
}

export interface PaymentVerifyResult {
  verified: boolean;
  message: string;
  facts?: VerifiedPaymentFacts;
}

export interface IPaymentGateway {
  initialize(
    request: PaymentInitializeRequest,
  ): Promise<PaymentInitializeResponse>;

  /** Calls the gateway's own verify API for `reference` and reports the facts. Never grants access itself. */
  verify(reference: string): Promise<PaymentVerifyResult>;

  /**
   * Validates the webhook signature against the exact raw bytes received and,
   * if valid, returns the verified facts for the activation path to act on.
   * Returns `null` for events that are not a successful charge (e.g.
   * `charge.failed`) — nothing to activate.
   */
  handleWebhook(
    rawBody: Buffer,
    signature: string | undefined,
  ): Promise<VerifiedPaymentFacts | null>;
}
