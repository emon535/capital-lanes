import type { WorldpayConfig } from "../config";
import type { PaymentLinkRequest, PaymentLinkResult, PaymentProvider } from "./provider";

// Worldpay Access "Hosted Payment Pages": we POST the amount, Worldpay returns a URL to its own
// card page (Apple Pay / Google Pay included), so card data never touches our servers (PCI SAQ A).
//
// NOT YET TESTED AGAINST A WORLDPAY ACCOUNT. Endpoint, media type and body follow Worldpay's
// published Hosted Payment Pages API; check them against the merchant's onboarding docs with the
// test (try.access.worldpay.com) credentials before switching WORLDPAY_BASE_URL to live.

const MEDIA = "application/vnd.worldpay.payment_pages-v1.hal+json";

export function worldpayProvider(cfg: WorldpayConfig, fetchImpl: typeof fetch = fetch): PaymentProvider {
  const auth = "Basic " + Buffer.from(`${cfg.username}:${cfg.password}`).toString("base64");
  return {
    name: "worldpay",
    async createPaymentLink(req: PaymentLinkRequest): Promise<PaymentLinkResult> {
      const back = (result: string) => `${cfg.returnUrl}?ref=${encodeURIComponent(req.bookingReference)}&result=${result}`;
      try {
        const res = await fetchImpl(`${cfg.baseUrl}/payment_pages`, {
          method: "POST",
          signal: AbortSignal.timeout(15_000),
          headers: { Authorization: auth, "Content-Type": MEDIA, Accept: MEDIA },
          body: JSON.stringify({
            transactionReference: req.transactionRef,
            merchant: { entity: cfg.entity },
            narrative: { line1: "Capital Lane" },
            value: { currency: req.currency, amount: req.amountPence },
            description: req.description.slice(0, 128),
            billingAddressName: req.customer.name,
            resultURLs: {
              successURL: back("success"),
              pendingURL: back("pending"),
              failureURL: back("failure"),
              errorURL: back("error"),
              cancelURL: back("cancel"),
              expiryURL: back("expired"),
            },
          }),
        });
        const body = (await res.json().catch(() => null)) as { url?: string } | null;
        if (!res.ok || !body?.url) return { ok: false, error: `Worldpay ${res.status}` };
        return { ok: true, checkoutUrl: body.url, providerRef: null };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
  };
}

/**
 * Worldpay event type -> our payment status. Unknown types are stored but change nothing.
 * Names as listed in Worldpay's "payment events" docs; verify with test webhooks.
 */
export const WORLDPAY_EVENT_STATUS: Record<string, "authorised" | "captured" | "failed" | "cancelled" | "refunded"> = {
  authorized: "authorised",
  sentforsettlement: "captured",
  settled: "captured",
  refused: "failed",
  error: "failed",
  expired: "cancelled",
  cancelled: "cancelled",
  refunded: "refunded",
  sentforrefund: "refunded",
};
