// Payment providers. Phase 1 only needs "make a payment link for this booking" (staff send it
// after confirming) and "a webhook says the payment changed". Worldpay is the provider; the stub
// stands in until Worldpay credentials exist, so the rest of the system can be built and tested.

export interface PaymentLinkRequest {
  /** Our unique reference for this attempt, e.g. CL-20261128-7K3Q-P1. */
  transactionRef: string;
  bookingReference: string;
  amountPence: number;
  currency: "GBP";
  description: string;
  customer: { name: string; email: string };
}

export type PaymentLinkResult =
  | { ok: true; checkoutUrl: string | null; providerRef: string | null }
  | { ok: false; error: string };

export interface PaymentProvider {
  readonly name: "worldpay" | "stub";
  createPaymentLink(req: PaymentLinkRequest): Promise<PaymentLinkResult>;
}

/** Records the attempt without contacting anyone. checkoutUrl stays null: staff take payment by phone. */
export const stubProvider: PaymentProvider = {
  name: "stub",
  async createPaymentLink() {
    return { ok: true, checkoutUrl: null, providerRef: null };
  },
};
