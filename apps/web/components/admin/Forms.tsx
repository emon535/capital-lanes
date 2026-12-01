"use client";

import { useActionState, useEffect, useRef } from "react";
import { useFormStatus } from "react-dom";
import type { BookingStatus } from "@capitallanes/booking";
import { addNote, changeDriver, changeStatus, createPaymentLink, saveDriver, signIn, type ActionState, type AssignState, type DriverFormState } from "@/lib/admin/actions";
import { useState } from "react";
import { ACTION_LABEL, ukPhone, vehicleLabel } from "@/lib/admin/format";
import type { Driver, LicenceStatus } from "@/lib/admin/types";
import { VEHICLE_CLASSES } from "@capitallanes/pricing";

function Submit({ children, className = "b", pendingText }: { children: React.ReactNode; className?: string; pendingText?: string }) {
  const { pending } = useFormStatus();
  return (
    <button className={className} disabled={pending} type="submit">
      {pending ? (pendingText ?? "Saving…") : children}
    </button>
  );
}

const Err = ({ s }: { s: ActionState }) => (s.error ? <p className="err" role="alert">{s.error}</p> : null);

export function LoginForm({ next, expired }: { next?: string; expired?: boolean }) {
  const [s, act] = useActionState(signIn, {});
  return (
    <form action={act} className="login-card" style={{ gap: 14 }}>
      {expired && !s.error && <p className="okmsg" style={{ textAlign: "center" }}>You were signed out. Please sign in again.</p>}
      <Err s={s} />
      <input type="hidden" name="next" value={next ?? ""} />
      <div className="f">
        <label htmlFor="email">Email</label>
        <input className="in" id="email" name="email" type="email" autoComplete="username" required autoFocus={!s.email} defaultValue={s.email} key={s.at} />
      </div>
      <div className="f">
        <label htmlFor="password">Password</label>
        <input className="in" id="password" name="password" type="password" autoComplete="current-password" required autoFocus={Boolean(s.email)} key={s.at} />
      </div>
      <Submit className="b gold wide" pendingText="Signing in…">
        Sign in
      </Submit>
    </form>
  );
}

/** One-click status change (confirm, complete) for queues. */
export function QuickStatus({ refId, to, rowVersion, label, gold }: { refId: string; to: BookingStatus; rowVersion: number; label?: string; gold?: boolean }) {
  const [s, act] = useActionState(changeStatus, {});
  return (
    <form action={act} title={s.error}>
      <input type="hidden" name="ref" value={refId} />
      <input type="hidden" name="to" value={to} />
      <input type="hidden" name="rowVersion" value={rowVersion} />
      <Submit className={`b sm ${gold ? "gold" : ""}`} pendingText="…">
        {s.error ? "Retry" : (label ?? ACTION_LABEL[to])}
      </Submit>
    </form>
  );
}

/** The status actions allowed from where the booking is now. */
export function StatusActions({
  refId,
  rowVersion,
  status,
  allowed,
  drivers,
  vehicleClass,
}: {
  refId: string;
  rowVersion: number;
  status: BookingStatus;
  allowed: BookingStatus[];
  drivers: DriverOption[];
  vehicleClass: string;
}) {
  const [s, act] = useActionState(changeStatus, {});
  const hidden = (
    <>
      <input type="hidden" name="ref" value={refId} />
      <input type="hidden" name="rowVersion" value={rowVersion} />
    </>
  );
  const primary: BookingStatus[] = ["confirmed", "assigned", "completed"];
  const rank = (t: BookingStatus) => ((status === "assigned" && t === "confirmed") || t === "requested" ? 3 : primary.includes(t) ? 0 : 2);
  const order = [...allowed].sort((a, b) => rank(a) - rank(b));

  if (!allowed.length) return <p className="muted" style={{ fontSize: 13 }}>This booking is closed. Add a note if something changes.</p>;

  return (
    <div className="actions">
      <Err s={s} />
      {order.map((to) => {
        if (to === "assigned") return <AssignForm key={to} refId={refId} rowVersion={rowVersion} drivers={drivers} vehicleClass={vehicleClass} mode="assign" />;
        if (to === "cancelled" || to === "no_show") {
          return (
            <details key={to} className="act-box">
              <summary className="soft" style={{ fontSize: 13, fontWeight: 600 }}>
                {ACTION_LABEL[to]}…
              </summary>
              <form action={act} className="actions">
                {hidden}
                <input type="hidden" name="to" value={to} />
                <div className="f">
                  <label htmlFor={`reason-${to}`}>Reason (kept in the history)</label>
                  <textarea id={`reason-${to}`} name="note" required maxLength={1000} placeholder={to === "cancelled" ? "Customer cancelled by phone…" : "Driver waited 45 min at arrivals…"} />
                </div>
                <Submit className="b">{ACTION_LABEL[to]}</Submit>
              </form>
            </details>
          );
        }
        // Going back a step (unassign, un-confirm) is a correction, not the main action.
        const back = (status === "assigned" && to === "confirmed") || to === "requested";
        const label = status === "assigned" && to === "confirmed" ? "Remove driver" : ACTION_LABEL[to];
        return (
          <form key={to} action={act}>
            {hidden}
            <input type="hidden" name="to" value={to} />
            <Submit className={`b wide ${!back && (to === "confirmed" || to === "completed") ? "gold" : "quiet"}`}>{label}</Submit>
          </form>
        );
      })}
    </div>
  );
}

export function NoteForm({ refId }: { refId: string }) {
  const [s, act] = useActionState(addNote, {});
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (s.ok) form.current?.reset();
  }, [s]);
  return (
    <form ref={form} action={act} className="actions">
      <input type="hidden" name="ref" value={refId} />
      <Err s={s} />
      <textarea name="text" required maxLength={2000} placeholder="Flight number, call notes, special requests…" aria-label="Note" />
      <div>
        <Submit className="b sm">Add note</Submit>
      </div>
    </form>
  );
}

export function PaymentLinkForm({ refId, disabled }: { refId: string; disabled?: string }) {
  const [s, act] = useActionState(createPaymentLink, {});
  return (
    <form action={act} className="actions">
      <input type="hidden" name="ref" value={refId} />
      <Err s={s} />
      {s.ok && !("url" in s && s.url) && <p className="okmsg">Payment recorded. Worldpay is not connected yet, so there is no link to send.</p>}
      {disabled ? (
        <p className="okmsg">{disabled}</p>
      ) : (
        <div>
          <Submit className="b sm" pendingText="Creating…">
            Create Worldpay payment link
          </Submit>
        </div>
      )}
    </form>
  );
}

export type DriverOption = Pick<Driver, "id" | "name" | "vehicleReg" | "vehicleClass" | "vehicleDescription"> & { licences: LicenceStatus };

/**
 * Pick who drives: drivers whose car matches the booked class first, then the rest, then a
 * one-off typed driver. A clash (driver busy within 2 h) comes back as a question with
 * "Assign anyway".
 */
export function AssignForm({
  refId,
  rowVersion,
  drivers,
  vehicleClass,
  mode,
  current,
}: {
  refId: string;
  rowVersion: number;
  drivers: DriverOption[];
  vehicleClass: string;
  mode: "assign" | "change";
  current?: string;
}) {
  const [s, act] = useActionState<AssignState, FormData>(mode === "assign" ? changeStatus : changeDriver, {});
  const matching = drivers.filter((d) => d.vehicleClass === vehicleClass);
  const others = drivers.filter((d) => d.vehicleClass !== vehicleClass);
  const [pick, setPick] = useState<string>(drivers.length ? "" : "other");
  const chosen = drivers.find((d) => d.id === pick);
  const label = (d: DriverOption) =>
    [d.name, d.vehicleReg, d.vehicleClass && d.vehicleClass !== vehicleClass ? vehicleLabel(d.vehicleClass) : null, d.licences.expired.length ? "licence expired" : null]
      .filter(Boolean)
      .join(" · ");
  return (
    <form action={act} className="act-box">
      <input type="hidden" name="ref" value={refId} />
      <input type="hidden" name="rowVersion" value={rowVersion} />
      {mode === "assign" && <input type="hidden" name="to" value="assigned" />}
      <h3>{mode === "assign" ? "Assign a driver" : "Change driver"}</h3>
      {s.error && (
        <p className="err" role="alert">
          {s.error}
        </p>
      )}
      <div className="f">
        <label htmlFor={`driverId-${mode}`}>Driver</label>
        {/* React resets forms after an action; re-mounting with the last pick keeps the choice for "Assign anyway". */}
        <select key={s.at ?? 0} id={`driverId-${mode}`} name="driverId" defaultValue={pick} onChange={(e) => setPick(e.target.value)} required>
          <option value="" disabled>
            Choose a driver…
          </option>
          {matching.length > 0 && (
            <optgroup label={`${vehicleLabel(vehicleClass)} cars`}>
              {matching.map((d) => (
                <option key={d.id} value={d.id} disabled={d.id === current}>
                  {label(d)}
                </option>
              ))}
            </optgroup>
          )}
          {others.length > 0 && (
            <optgroup label={matching.length ? "Other drivers" : "Drivers"}>
              {others.map((d) => (
                <option key={d.id} value={d.id} disabled={d.id === current}>
                  {label(d)}
                </option>
              ))}
            </optgroup>
          )}
          <option value="other">Someone not on the list…</option>
        </select>
      </div>
      {chosen && (chosen.licences.expired.length > 0 || chosen.licences.expiring.length > 0) && (
        <p className="okmsg">
          {chosen.licences.expired.length > 0 && <>Expired: {chosen.licences.expired.join(", ")}. </>}
          {chosen.licences.expiring.map((x) => `${x.label} expires ${x.date}`).join(", ")}
        </p>
      )}
      {pick === "other" && (
        <>
          <div className="f">
            <label htmlFor={`driverName-${mode}`}>Driver name</label>
            <input className="in" id={`driverName-${mode}`} name="driverName" required minLength={2} maxLength={80} />
          </div>
          <div className="row2">
            <div className="f">
              <label htmlFor={`driverPhone-${mode}`}>Phone</label>
              <input className="in" id={`driverPhone-${mode}`} name="driverPhone" maxLength={30} inputMode="tel" />
            </div>
            <div className="f">
              <label htmlFor={`vehicleReg-${mode}`}>Car reg</label>
              <input className="in" id={`vehicleReg-${mode}`} name="vehicleReg" maxLength={12} style={{ textTransform: "uppercase" }} />
            </div>
          </div>
        </>
      )}
      {mode === "change" && <input className="in" name="note" maxLength={1000} placeholder="Why the change (optional)" aria-label="Reason" />}
      {s.clash ? (
        <div className="row2">
          <button type="submit" className="b quiet">
            Check again
          </button>
          <button type="submit" className="b gold" name="allowClash" value="1">
            Assign anyway
          </button>
        </div>
      ) : (
        <Submit className="b gold">{mode === "assign" ? "Assign driver" : "Change driver"}</Submit>
      )}
    </form>
  );
}

const FIELD_LABEL: Record<string, string> = {
  name: "Full name",
  phone: "Mobile",
  email: "Email",
  phvLicenceNumber: "Private hire licence no.",
  phvLicenceExpires: "Private hire licence expires",
  drivingLicenceExpires: "Driving licence expires",
  vehicleReg: "Car reg",
  vehicleDescription: "Car (make, model, colour)",
  vehicleClass: "Car class",
  vehicleLicenceExpires: "Vehicle licence expires",
  notes: "Notes",
};

export function DriverForm({ driver }: { driver?: Driver }) {
  const [s, act] = useActionState<DriverFormState, FormData>(saveDriver, {});
  const v = (k: keyof Driver) =>
    s.values?.[k as string] ?? (k === "phone" && driver ? ukPhone(driver.phone) : ((driver?.[k] as string | null | undefined) ?? ""));
  const field = (k: keyof Driver & string, props: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <div className="f">
      <label htmlFor={k}>{FIELD_LABEL[k]}</label>
      <input className="in" id={k} name={k} defaultValue={v(k)} key={`${k}-${s.at ?? 0}`} aria-invalid={Boolean(s.fieldErrors?.[k])} {...props} />
      {s.fieldErrors?.[k] && <span className="ferr">{s.fieldErrors[k]}</span>}
    </div>
  );
  return (
    <form action={act} className="driver-form">
      {driver && <input type="hidden" name="id" value={driver.id} />}
      {s.error && (
        <p className="err" role="alert">
          {s.error}
        </p>
      )}
      <section className="panel">
        <div className="panel-h">
          <h2>Driver</h2>
        </div>
        <div className="panel-b form-grid">
          {field("name", { required: true, minLength: 2, maxLength: 80, autoComplete: "off" })}
          {field("phone", { required: true, inputMode: "tel", maxLength: 30 })}
          {field("email", { type: "email", maxLength: 200 })}
          {field("phvLicenceNumber", { maxLength: 30 })}
          {field("phvLicenceExpires", { type: "date" })}
          {field("drivingLicenceExpires", { type: "date" })}
        </div>
      </section>
      <section className="panel">
        <div className="panel-h">
          <h2>Car</h2>
        </div>
        <div className="panel-b form-grid">
          {field("vehicleReg", { maxLength: 12, style: { textTransform: "uppercase" } })}
          {field("vehicleDescription", { maxLength: 80, placeholder: "Mercedes E-Class, black" })}
          <div className="f">
            <label htmlFor="vehicleClass">{FIELD_LABEL.vehicleClass}</label>
            <select id="vehicleClass" name="vehicleClass" defaultValue={v("vehicleClass")} key={`vc-${s.at ?? 0}`}>
              <option value="">Not set</option>
              {VEHICLE_CLASSES.map((c) => (
                <option key={c} value={c}>
                  {vehicleLabel(c)}
                </option>
              ))}
            </select>
          </div>
          {field("vehicleLicenceExpires", { type: "date" })}
        </div>
      </section>
      <section className="panel">
        <div className="panel-h">
          <h2>Notes</h2>
          <span className="muted" style={{ fontSize: 12 }}>
            Staff only
          </span>
        </div>
        <div className="panel-b">
          <textarea name="notes" defaultValue={v("notes")} key={`n-${s.at ?? 0}`} maxLength={2000} placeholder="Languages, airports they know, availability…" aria-label="Notes" />
        </div>
      </section>
      <div>
        <Submit className="b gold" pendingText="Saving…">
          {driver ? "Save changes" : "Add driver"}
        </Submit>
      </div>
    </form>
  );
}
