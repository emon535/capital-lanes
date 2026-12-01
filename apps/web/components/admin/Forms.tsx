"use client";

import { useActionState, useEffect, useRef } from "react";
import { useFormStatus } from "react-dom";
import type { BookingStatus } from "@capitallanes/booking";
import { addNote, changeStatus, createPaymentLink, signIn, type ActionState } from "@/lib/admin/actions";
import { ACTION_LABEL } from "@/lib/admin/format";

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
  driver,
}: {
  refId: string;
  rowVersion: number;
  status: BookingStatus;
  allowed: BookingStatus[];
  driver?: { name: string; phone?: string; vehicleReg?: string } | null;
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
        if (to === "assigned") {
          return (
            <form key={to} action={act} className="act-box">
              {hidden}
              <input type="hidden" name="to" value="assigned" />
              <h3>Assign a driver</h3>
              <div className="f">
                <label htmlFor="driverName">Driver name</label>
                <input className="in" id="driverName" name="driverName" required minLength={2} maxLength={80} defaultValue={driver?.name} />
              </div>
              <div className="row2">
                <div className="f">
                  <label htmlFor="driverPhone">Phone</label>
                  <input className="in" id="driverPhone" name="driverPhone" maxLength={30} inputMode="tel" defaultValue={driver?.phone} />
                </div>
                <div className="f">
                  <label htmlFor="vehicleReg">Car reg</label>
                  <input className="in" id="vehicleReg" name="vehicleReg" maxLength={12} style={{ textTransform: "uppercase" }} defaultValue={driver?.vehicleReg} />
                </div>
              </div>
              <Submit className="b gold">Assign driver</Submit>
            </form>
          );
        }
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
