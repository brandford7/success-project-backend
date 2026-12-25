export enum PaymentGateway {
  PAYSTACK = 'paystack',
  KORA = 'kora',
  CRYPTO = 'crypto',
  /** Not a real payment rail — tags subscriptions created by an admin grant. */
  ADMIN = 'admin',
}
