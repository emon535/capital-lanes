import "server-only";

import { PAYMENT_LABELS, formatLondonDate, formatLondonDateTime, londonParts, type BookingRecord } from "@capitallanes/booking";
import { FIRST_RIDE_DISCOUNT_PERCENT, VEHICLE_LABELS, formatPence } from "@capitallanes/pricing";
import { COMPANY, CONTACT, SITE_URL } from "@/content/site";

// The two booking emails: one to Capital Lane with everything needed to confirm the job,
// one to the customer acknowledging the request. HTML uses inline styles and tables only,
// which is what email clients reliably render. Every customer value is escaped.

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

type Row = [label: string, value: string | undefined, strong?: boolean];

function rowsHtml(rows: Row[]) {
  return rows
    .filter((r): r is [string, string, boolean?] => !!r[1])
    .map(
      ([k, v, strong]) =>
        `<tr><td style="padding:8px 12px 8px 0;color:#7e7a74;font-size:13px;vertical-align:top;white-space:nowrap">${esc(k)}</td>` +
        `<td style="padding:8px 0;color:#f2efea;font-size:14px;${strong ? "font-weight:600;color:#ebd3a0;" : ""}">${esc(v).replace(/\n/g, "<br>")}</td></tr>`,
    )
    .join("");
}

const rowsText = (rows: Row[]) =>
  rows
    .filter((r) => !!r[1])
    .map(([k, v]) => `${k}: ${v}`)
    .join("\n");

function layout(title: string, intro: string, rows: Row[], outro: string) {
  return `<!doctype html><html><body style="margin:0;background:#050505;font-family:Helvetica,Arial,sans-serif">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#050505;padding:24px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:#101010;border:1px solid #262626">
<tr><td style="padding:24px 28px;border-bottom:1px solid #262626">
<div style="font-family:Georgia,serif;font-size:22px;letter-spacing:4px;color:#d4b06a">CAPITAL LANE</div>
<div style="font-size:11px;letter-spacing:3px;color:#7e7a74;text-transform:uppercase;margin-top:4px">Chauffeur service</div></td></tr>
<tr><td style="padding:24px 28px 8px">
<h1 style="margin:0 0 10px;font-family:Georgia,serif;font-weight:400;font-size:24px;color:#f2efea">${esc(title)}</h1>
<p style="margin:0;color:#b9b5ae;font-size:14px;line-height:1.6">${intro}</p></td></tr>
<tr><td style="padding:8px 28px 16px"><table role="presentation" cellpadding="0" cellspacing="0" width="100%">${rowsHtml(rows)}</table></td></tr>
<tr><td style="padding:16px 28px 28px;border-top:1px solid #262626;color:#b9b5ae;font-size:13px;line-height:1.6">${outro}</td></tr>
</table>
<p style="color:#7e7a74;font-size:11px;margin:16px 0 0">${esc(COMPANY.legalName)} · ${esc(CONTACT.phoneDisplay)} · ${esc(SITE_URL.replace(/^https?:\/\//, ""))}</p>
</td></tr></table></body></html>`;
}

function bookingRows(b: BookingRecord, audience: "business" | "customer"): Row[] {
  const pickupAt = new Date(b.journey.pickupAt);
  const p = b.price;
  const priceRows: Row[] = p.discount
    ? [
        ["Calculated price", formatPence(p.quotedPence)],
        [`First-ride discount (${p.discount.percent}%)`, `-${formatPence(p.discount.pence)}`],
        ["Final price", formatPence(p.finalPence), true],
      ]
    : [["Final price", formatPence(p.finalPence), true]];
  const extra = b.extra;
  return [
    ["Booking ID", b.reference, true],
    ["Date of booking", formatLondonDateTime(new Date(b.createdAt))],
    ["Name", b.customer.name],
    ["Phone", b.customer.phone],
    ["Email", b.customer.email],
    ["Journey date", formatLondonDate(pickupAt)],
    ["Pick-up time", londonParts(pickupAt).time],
    ["Pick-up address", b.journey.pickup.text],
    ["Drop-off address", b.journey.dropoff.text],
    ["Car", VEHICLE_LABELS[b.journey.vehicleClass]],
    ["Passengers", String(b.journey.passengers)],
    ["Bags", extra.bags !== undefined ? String(extra.bags) : undefined],
    ...priceRows,
    [
      "Promo code",
      b.promoCode ? (audience === "business" ? `${b.promoCode} (not checked or applied yet)` : `${b.promoCode} (we will apply it if valid)`) : undefined,
    ],
    ["Payment method", PAYMENT_LABELS[b.payment.method]],
    ["Notes", [extra.quoteNote, extra.driverNotes].filter(Boolean).join("\n") || undefined],
    ...(audience === "business"
      ? ([
          [
            "Route",
            b.journey.distanceMeters
              ? `${(b.journey.distanceMeters / 1609.344).toFixed(1)} mi, about ${Math.round((b.journey.durationSeconds ?? 0) / 60)} min (${b.journey.priceKind} fare)`
              : `${b.journey.priceKind} fare`,
          ],
          ["Postcodes", [b.journey.pickup.postcode, b.journey.dropoff.postcode].filter(Boolean).join(" → ") || undefined],
        ] as Row[])
      : []),
  ];
}

export function businessEmail(b: BookingRecord) {
  const when = formatLondonDateTime(new Date(b.journey.pickupAt));
  const rows = bookingRows(b, "business");
  const firstRide = !b.price.firstRideClaimed
    ? "Not a first ride, so no discount."
    : b.price.firstRideApplied === false
      ? "The customer ticked first ride, but an earlier booking has the same email or phone, so the full price applies."
      : `The customer says this is their first ride, so the ${FIRST_RIDE_DISCOUNT_PERCENT}% first-ride price is shown. Please check before confirming.`;
  const todo =
    "To do: call or email the customer to confirm, then send a Worldpay payment link for the final price. Reply to this email to write to the customer.";
  return {
    subject: `New booking ${b.reference} · ${when} · ${formatPence(b.price.finalPence)}`,
    html: layout(
      `New booking ${b.reference}`,
      `${esc(b.customer.name)} booked the ${esc(VEHICLE_LABELS[b.journey.vehicleClass])} car for ${esc(when)}. ${esc(firstRide)}`,
      rows,
      esc(todo),
    ),
    text: `New booking ${b.reference}\n\n${rowsText(rows)}\n\n${firstRide}\n${todo}\n`,
  };
}

export function customerEmail(b: BookingRecord) {
  const rows = bookingRows(b, "customer");
  const intro = `Thank you, ${b.customer.name.split(/\s+/)[0]}. We have your booking request and will confirm it shortly by phone or email.`;
  const pay =
    "Payment: once we confirm, we will email you a secure Worldpay link to pay the final price in full online. Nothing is charged until then.";
  const help = `Questions or changes? Reply to this email, call ${CONTACT.phoneDisplay} or message us on WhatsApp ${CONTACT.whatsappDisplay}. Please quote ${b.reference}.`;
  return {
    subject: `Your Capital Lane booking request ${b.reference}`,
    html: layout(
      "Booking request received",
      esc(intro),
      rows,
      `<p style="margin:0 0 10px">${esc(pay)}</p><p style="margin:0">${esc(help)}</p>`,
    ),
    text: `${intro}\n\n${rowsText(rows)}\n\n${pay}\n\n${help}\n\n${COMPANY.legalName}\n`,
  };
}
