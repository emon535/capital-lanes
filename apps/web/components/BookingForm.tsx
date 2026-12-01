"use client";

import { useActionState, useState } from "react";
import { PAYMENT_LABELS } from "@capitallanes/booking";
import { firstRidePrice, formatPence } from "@capitallanes/pricing";
import { submitBooking, type BookingState } from "@/app/(site)/book/actions";
import { Arrow, Calendar, Card, Check, Clock, Gift, Person, Phone } from "@/components/home/Icons";

export interface BookingJourney {
  from: string;
  fromId?: string;
  to: string;
  toId?: string;
  s?: string;
  pax: number;
  car: string;
  bags?: string;
  note?: string;
  date: string;
  time: string;
}

interface Props {
  journey: BookingJourney;
  quotedPence: number;
  discountPercent: number;
  /** Earliest bookable date (London), for the date picker. */
  minDate: string;
  phoneDisplay: string;
  phoneHref: string;
  /** Random id made when the page renders. Sent as the API's Idempotency-Key, so a double submit books once. */
  submissionId: string;
}

const initial: BookingState = { status: "idle" };

export function BookingForm({ journey, quotedPence: quoted0, discountPercent, minDate, phoneDisplay, phoneHref, submissionId }: Props) {
  const [state, action, pending] = useActionState(submitBooking, initial);
  const v = state.status === "error" ? state.values : {};
  const errs = (state.status === "error" && state.fieldErrors) || {};
  const quotedPence = (state.status === "error" && state.newQuotedPence) || quoted0;

  const [firstRide, setFirstRide] = useState(true);
  const [date, setDate] = useState(journey.date);
  const [time, setTime] = useState(journey.time);
  const finalPence = firstRide ? firstRidePrice(quotedPence, discountPercent) : quotedPence;

  if (state.status === "done") {
    return (
      <div className="bk-done" role="status">
        <span className="tick">
          <Check />
        </span>
        <p className="eyebrow">Booking request sent</p>
        <h2>
          Booking ID <em>{state.reference}</em>
        </h2>
        <p>
          Thank you. We will confirm your journey shortly by phone or email
          {state.customerEmailSent ? (
            <>
              , and we have sent the details to <b>{state.email}</b>
            </>
          ) : null}
          . Once confirmed, we email you a secure Worldpay link to pay {formatPence(state.finalPence)} in full.
        </p>
        {state.firstRideRefused && (
          <p className="note">
            We found an earlier booking with your email or phone number, so the first-ride discount does not apply to this
            one.
          </p>
        )}
        {!state.customerEmailSent && (
          <p className="note">
            We could not email your copy just now, so please note your booking ID. Questions? Call{" "}
            <a href={phoneHref}>{phoneDisplay}</a>.
          </p>
        )}
      </div>
    );
  }

  const field = (name: string, label: string, input: React.ReactNode, icon: React.ReactNode) => (
    <div className={errs[name] ? "qf bad" : "qf"}>
      {icon}
      <div className="field">
        <label htmlFor={`bk-${name}`}>{label}</label>
        {input}
        {errs[name] && (
          <span className="err" id={`bk-${name}-err`}>
            {errs[name]}
          </span>
        )}
      </div>
    </div>
  );
  const aria = (name: string) => (errs[name] ? { "aria-invalid": true, "aria-describedby": `bk-${name}-err` } : {});

  return (
    <form action={action} className="bk-form">
      {(["from", "fromId", "to", "toId", "s", "bags", "note"] as const).map((k) =>
        journey[k] ? <input key={k} type="hidden" name={k} value={journey[k]} /> : null,
      )}
      <input type="hidden" name="pax" value={journey.pax} />
      <input type="hidden" name="car" value={journey.car} />
      <input type="hidden" name="shownPence" value={quotedPence} />
      <input type="hidden" name="submissionId" value={submissionId} />
      {/* Honeypot for bots. Hidden from people and screen readers. */}
      <div className="hp" aria-hidden="true">
        <label htmlFor="bk-website">Website</label>
        <input id="bk-website" name="website" type="text" tabIndex={-1} autoComplete="off" defaultValue="" />
      </div>

      <fieldset>
        <legend className="eyebrow">Your details</legend>
        {field(
          "name",
          "Full name",
          <input id="bk-name" name="name" required minLength={2} maxLength={80} autoComplete="name" defaultValue={v.name} {...aria("name")} />,
          <Person />,
        )}
        <div className="q2">
          {field(
            "phone",
            "Phone",
            <input id="bk-phone" name="phone" type="tel" required autoComplete="tel" placeholder="07..." defaultValue={v.phone} {...aria("phone")} />,
            <Phone />,
          )}
          {field(
            "email",
            "Email",
            <input id="bk-email" name="email" type="email" required autoComplete="email" defaultValue={v.email} {...aria("email")} />,
            <Card />,
          )}
        </div>
      </fieldset>

      <fieldset>
        <legend className="eyebrow">When</legend>
        <div className="q2">
          {field(
            "date",
            "Journey date",
            <input id="bk-date" name="date" type="date" required min={minDate} value={date} onChange={(e) => setDate(e.target.value)} {...aria("date")} />,
            <Calendar />,
          )}
          {field(
            "time",
            "Pick-up time",
            <input id="bk-time" name="time" type="time" required value={time} onChange={(e) => setTime(e.target.value)} {...aria("time")} />,
            <Clock />,
          )}
        </div>
        <div className={errs.driverNotes ? "qf bad" : "qf"}>
          <div className="field">
            <label htmlFor="bk-driverNotes">Notes for your driver (optional)</label>
            <textarea
              id="bk-driverNotes"
              name="driverNotes"
              rows={2}
              maxLength={500}
              placeholder="Flight number, house or flat number, child seats"
              defaultValue={v.driverNotes}
            />
          </div>
        </div>
      </fieldset>

      <fieldset>
        <legend className="eyebrow">Price and payment</legend>
        {discountPercent > 0 && (
          <label className="bk-check">
            <input type="checkbox" name="firstRide" checked={firstRide} onChange={(e) => setFirstRide(e.target.checked)} />
            <span>
              <Gift size={16} /> This is my first ride with Capital Lane ({discountPercent}% off)
            </span>
          </label>
        )}
        {field(
          "promoCode",
          "Promo code (optional)",
          <input
            id="bk-promoCode"
            name="promoCode"
            maxLength={32}
            autoCapitalize="characters"
            autoComplete="off"
            defaultValue={v.promoCode}
            {...aria("promoCode")}
          />,
          <Gift />,
        )}

        <div className="bk-pay" role="radiogroup" aria-label="Payment method">
          <label className="on">
            <input type="radio" name="payment" value="worldpay_online" defaultChecked required />
            <span>
              <b>{PAYMENT_LABELS.worldpay_online}</b>
              <small>Once we confirm your booking, we email you a secure Worldpay link to pay in full. Nothing is charged now.</small>
            </span>
          </label>
        </div>

        <dl className="bk-price" aria-live="polite">
          <div>
            <dt>Calculated price</dt>
            <dd className={finalPence < quotedPence ? "was" : undefined}>{formatPence(quotedPence)}</dd>
          </div>
          {finalPence < quotedPence && (
            <div>
              <dt>First-ride discount ({discountPercent}%)</dt>
              <dd>-{formatPence(quotedPence - finalPence)}</dd>
            </div>
          )}
          <div className="total">
            <dt>Final price</dt>
            <dd>{formatPence(finalPence)}</dd>
          </div>
        </dl>
      </fieldset>

      {state.status === "error" && (
        <p className="review-note bk-alert" role="alert">
          {state.message}
        </p>
      )}

      <button type="submit" className="btn btn-gold" disabled={pending}>
        {pending ? "Sending..." : "Send booking request"} <Arrow />
      </button>
      <p className="fine-print">
        All-in, one way, VAT included. We confirm every booking personally. A first-ride discount applies once per customer
        and phone number; any promo code is checked when we confirm.
      </p>
    </form>
  );
}
