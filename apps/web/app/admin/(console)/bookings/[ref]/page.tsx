import Link from "next/link";
import { notFound } from "next/navigation";
import { CopyButton } from "@/components/admin/CopyButton";
import { PaymentBadge, StatusBadge } from "@/components/admin/Badges";
import { AssignForm, NoteForm, PaymentLinkForm, StatusActions } from "@/components/admin/Forms";
import { getBooking, listDrivers } from "@/lib/admin/data";
import { ApiError } from "@/lib/admin/session";
import {
  actorLabel,
  dayLabel,
  londonTime,
  longDate,
  money,
  PAYMENT_LABEL,
  place,
  relative,
  shortDate,
  STATUS_LABEL,
  ukPhone,
  vehicleLabel,
  whatsappHref,
} from "@/lib/admin/format";
import type { BookingDetail, BookingEvent } from "@/lib/admin/types";

export async function generateMetadata({ params }: { params: Promise<{ ref: string }> }) {
  return { title: (await params).ref };
}

async function load(ref: string): Promise<BookingDetail> {
  try {
    return await getBooking(ref);
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) notFound();
    throw err;
  }
}

function eventText(e: BookingEvent) {
  switch (e.type) {
    case "created":
      return "Booking request received";
    case "status_changed":
      if (e.toStatus === "assigned" && e.data?.driver) return `Driver assigned: ${e.data.driver.name}${e.data.driver.vehicleReg ? ` (${e.data.driver.vehicleReg})` : ""}`;
      if (e.fromStatus === "assigned" && e.toStatus === "confirmed") return "Driver removed";
      return `${STATUS_LABEL[e.fromStatus!]} → ${STATUS_LABEL[e.toStatus!]}`;
    case "driver_changed":
      return `Driver changed${(e.data?.previous as { name?: string } | undefined)?.name ? ` from ${(e.data!.previous as { name: string }).name}` : ""} to ${e.data?.driver?.name ?? "?"}`;
    case "note":
      return "Note";
    case "payment":
      return e.data?.action === "link_created" ? `Payment link created (${e.data.amount ?? ""})` : `Payment: ${String(e.data?.status ?? e.data?.type ?? "update")}`;
    default:
      return e.type;
  }
}

const km = (m?: number) => (m ? `${(m / 1609.344).toFixed(1)} mi` : "—");
const mins = (s?: number) => (s ? (s >= 3600 ? `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min` : `${Math.round(s / 60)} min`) : "—");

export default async function BookingPage({ params }: { params: Promise<{ ref: string }> }) {
  const { ref } = await params;
  const [d, driverList] = await Promise.all([load(ref), listDrivers()]);
  const driverOptions = driverList.map(({ id, name, vehicleReg, vehicleClass, vehicleDescription, licences }) => ({ id, name, vehicleReg, vehicleClass, vehicleDescription, licences }));
  const b = d.booking;
  const j = b.journey;
  const paid = b.payment.status === "paid";
  const payDisabled =
    b.status === "requested" ? "Confirm the booking before taking payment." : b.status === "cancelled" ? "Cancelled bookings can't be paid." : paid ? "Paid in full." : undefined;
  const summaryText = [
    `${b.reference} · ${longDate(j.pickupAt)} ${londonTime(j.pickupAt)}`,
    `From: ${j.pickup.text}`,
    `To: ${j.dropoff.text}`,
    `${vehicleLabel(j.vehicleClass)}, ${j.passengers} passengers${b.extra.bags ? `, ${b.extra.bags} bags` : ""}`,
    `Passenger: ${b.customer.name} ${ukPhone(b.customer.phone)}`,
    b.extra.driverNotes ? `Notes: ${b.extra.driverNotes}` : "",
  ]
    .filter(Boolean)
    .join("\n");

  return (
    <>
      <div className="adm-top">
        <div>
          <div className="sub" style={{ marginBottom: 6 }}>
            <Link href="/admin/bookings" className="gold">
              ← Bookings
            </Link>
          </div>
          <h1 style={{ display: "flex", alignItems: "center", gap: 14, flexWrap: "wrap" }}>
            <span className="mono">{b.reference}</span>
            <StatusBadge status={b.status} />
          </h1>
          <div className="sub">
            {dayLabel(j.pickupAt)} at {londonTime(j.pickupAt)} · {relative(j.pickupAt)} · booked {shortDate(b.createdAt)} {londonTime(b.createdAt)} via {b.source}
          </div>
        </div>
        <CopyButton text={summaryText} label="Copy job sheet" />
      </div>

      <div className="detail">
        <div className="stack">
          <section className="panel">
            <div className="panel-h">
              <h2>Journey</h2>
              <span className="soft mono">
                {longDate(j.pickupAt)}, {londonTime(j.pickupAt)}
              </span>
            </div>
            <div className="panel-b trip">
              <span className="dot" />
              <div className="p">
                <span>Pick-up</span>
                <b>{j.pickup.text}</b>
              </div>
              <span className="bar" />
              <div />
              <span className="dot end" />
              <div className="p" style={{ paddingBottom: 0 }}>
                <span>Drop-off</span>
                <b>{j.dropoff.text}</b>
              </div>
            </div>
            <div className="facts">
              <div>
                <span className="lbl">Car</span>
                {vehicleLabel(j.vehicleClass)}
              </div>
              <div>
                <span className="lbl">Passengers</span>
                {j.passengers}
                {b.extra.bags !== undefined && <span className="muted"> · {b.extra.bags} {b.extra.bags === 1 ? "bag" : "bags"}</span>}
              </div>
              <div>
                <span className="lbl">Distance</span>
                {km(j.distanceMeters)}
              </div>
              <div>
                <span className="lbl">Drive time</span>
                {mins(j.durationSeconds)}
              </div>
            </div>
            {(b.extra.driverNotes || b.extra.quoteNote) && (
              <div className="panel-b" style={{ borderTop: "1px solid var(--line)" }}>
                <dl className="dl">
                  {b.extra.driverNotes && (
                    <>
                      <dt>For the driver</dt>
                      <dd>{b.extra.driverNotes}</dd>
                    </>
                  )}
                  {b.extra.quoteNote && (
                    <>
                      <dt>Customer asked</dt>
                      <dd>{b.extra.quoteNote}</dd>
                    </>
                  )}
                </dl>
              </div>
            )}
          </section>

          <div className="halves">
            <section className="panel">
              <div className="panel-h">
                <h2>Customer</h2>
                {d.otherBookings.length > 0 ? <span className="pill">{d.otherBookings.length + 1} bookings</span> : <span className="pill hot">New customer</span>}
              </div>
              <div className="panel-b">
                <div style={{ fontSize: 17, fontWeight: 500 }}>{b.customer.name}</div>
                {d.customer?.company && <div className="soft">{d.customer.company}</div>}
                <dl className="dl" style={{ marginTop: 12 }}>
                  <dt>Phone</dt>
                  <dd className="mono">{ukPhone(b.customer.phone)}</dd>
                  <dt>Email</dt>
                  <dd>{b.customer.email}</dd>
                  {d.customer && (
                    <>
                      <dt>Customer since</dt>
                      <dd>{shortDate(d.customer.since)}</dd>
                    </>
                  )}
                </dl>
                <div className="contact-row">
                  <a className="b sm" href={`tel:${b.customer.phone}`}>
                    Call
                  </a>
                  <a className="b sm" href={whatsappHref(b.customer.phone)} target="_blank" rel="noopener noreferrer">
                    WhatsApp
                  </a>
                  <a className="b sm quiet" href={`mailto:${b.customer.email}?subject=${encodeURIComponent(`Your Capital Lane booking ${b.reference}`)}`}>
                    Email
                  </a>
                </div>
                {d.otherBookings.length > 0 && (
                  <div style={{ marginTop: 16 }}>
                    <div className="lbl" style={{ marginBottom: 6 }}>
                      Other bookings
                    </div>
                    {d.otherBookings.slice(0, 5).map((o) => (
                      <Link key={o.reference} href={`/admin/bookings/${o.reference}`} className="price-row" style={{ fontSize: 13 }}>
                        <span className="mono soft">{o.reference}</span>
                        <span className="muted">
                          {shortDate(o.pickupAt)} · {STATUS_LABEL[o.status]}
                        </span>
                      </Link>
                    ))}
                  </div>
                )}
              </div>
            </section>

            <section className="panel">
              <div className="panel-h">
                <h2>Price & payment</h2>
                <PaymentBadge status={b.payment.status} />
              </div>
              <div className="panel-b">
                <div className="price-row">
                  <span className="soft">{j.priceKind === "fixed" ? "Fixed airport fare" : "Distance fare"}</span>
                  <span className="mono">{money(b.price.quotedPence)}</span>
                </div>
                {b.price.discount && (
                  <div className="price-row">
                    <span className="soft">First ride −{b.price.discount.percent}%</span>
                    <span className="mono">−{money(b.price.discount.pence)}</span>
                  </div>
                )}
                {b.price.firstRideClaimed && !b.price.firstRideApplied && (
                  <div className="price-row">
                    <span className="muted">First ride claimed, not eligible (earlier booking)</span>
                  </div>
                )}
                {b.promoCode && (
                  <div className="price-row">
                    <span className="muted">Promo code entered</span>
                    <span className="mono">{b.promoCode}</span>
                  </div>
                )}
                <div className="price-row total">
                  <span>Total</span>
                  <span className="mono gold">{money(b.price.finalPence)}</span>
                </div>
                <div style={{ marginTop: 14 }}>
                  {d.payments.map((p) => (
                    <div key={p.id} className="price-row" style={{ fontSize: 12 }}>
                      <span className="mono muted">{p.transactionRef}</span>
                      <span>
                        {PAYMENT_LABEL[p.status] ?? p.status.replace("_", " ")} · {money(p.amountPence)}
                      </span>
                    </div>
                  ))}
                  {d.payments.find((p) => p.checkoutUrl && p.status === "link_sent") && (
                    <div className="contact-row">
                      <CopyButton text={d.payments.find((p) => p.checkoutUrl && p.status === "link_sent")!.checkoutUrl!} label="Copy payment link" />
                    </div>
                  )}
                  <div style={{ marginTop: 10 }}>
                    <PaymentLinkForm refId={b.reference} disabled={payDisabled} />
                  </div>
                </div>
              </div>
            </section>
          </div>

          <section className="panel">
            <div className="panel-h">
              <h2>History & notes</h2>
              <span className="muted" style={{ fontSize: 12 }}>
                Visible to staff only
              </span>
            </div>
            <div className="panel-b">
              <NoteForm refId={b.reference} />
              <div className="timeline" style={{ marginTop: 18 }}>
                {[...d.events].reverse().map((e) => (
                  <div key={e.id} className="tl">
                    <span className={`d ${e.type === "status_changed" || e.type === "driver_changed" ? "st" : e.type === "note" ? "nt" : ""}`} />
                    <div>
                      <div className="t">{eventText(e)}</div>
                      <div className="w">
                        {actorLabel(e.actor)} · {shortDate(e.at)} {londonTime(e.at)}
                      </div>
                      {e.data?.note && <blockquote>{e.data.note}</blockquote>}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </section>
        </div>

        <div className="stack" style={{ position: "sticky", top: 20 }}>
          <section className="panel" id="assign">
            <div className="panel-h">
              <h2>Next step</h2>
            </div>
            <div className="panel-b">
              <StatusActions refId={b.reference} rowVersion={d.rowVersion} status={b.status} allowed={d.allowedNext} drivers={driverOptions} vehicleClass={j.vehicleClass} />
            </div>
          </section>
          <section className="panel">
            <div className="panel-h">
              <h2>Driver</h2>
            </div>
            <div className="panel-b">
              {d.driver ? (
                <div className="driver-card">
                  <span className="av">{d.driver.name.slice(0, 1).toUpperCase()}</span>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontWeight: 600 }}>
                      {d.driver.driverId ? (
                        <Link href={`/admin/drivers/${d.driver.driverId}`} className="gold">
                          {d.driver.name}
                        </Link>
                      ) : (
                        <>
                          {d.driver.name} <span className="muted" style={{ fontWeight: 400, fontSize: 12 }}>(not on the list)</span>
                        </>
                      )}
                    </div>
                    <div className="muted mono" style={{ fontSize: 12 }}>
                      {[d.driver.phone && ukPhone(d.driver.phone), d.driver.vehicleReg].filter(Boolean).join(" · ") || "No phone or reg recorded"}
                    </div>
                    <div className="muted" style={{ fontSize: 11, marginTop: 2 }}>
                      Assigned by {actorLabel(d.driver.by)}, {shortDate(d.driver.assignedAt)} {londonTime(d.driver.assignedAt)}
                    </div>
                  </div>
                </div>
              ) : (
                <p className="muted" style={{ fontSize: 13 }}>
                  {b.status === "requested" ? "Confirm the booking, then assign a driver." : b.status === "confirmed" ? "No driver yet." : "No driver was assigned."}
                </p>
              )}
              {b.status === "assigned" && (
                <details style={{ marginTop: 14 }}>
                  <summary className="gold" style={{ fontSize: 13 }}>
                    Change driver…
                  </summary>
                  <div style={{ marginTop: 10 }}>
                    <AssignForm refId={b.reference} rowVersion={d.rowVersion} drivers={driverOptions} vehicleClass={j.vehicleClass} mode="change" current={d.driver?.driverId} />
                  </div>
                </details>
              )}
            </div>
          </section>
        </div>
      </div>
    </>
  );
}
