import Link from "next/link";
import type { AdminBooking } from "@/lib/admin/types";
import { dayLabel, londonTime, money, place, relative, vehicleLabel } from "@/lib/admin/format";
import { PaymentBadge, StatusBadge } from "./Badges";

/** One booking in a dashboard queue. `action` renders on the right (e.g. a quick Confirm). */
export function JobRow({ b, action, show = "status" }: { b: AdminBooking; action?: React.ReactNode; show?: "status" | "relative" | "driver" }) {
  return (
    <div className="job">
      <Link href={`/admin/bookings/${b.reference}`} className="when">
        <b className="mono">{londonTime(b.journey.pickupAt)}</b>
        <span>{dayLabel(b.journey.pickupAt)}</span>
      </Link>
      <Link href={`/admin/bookings/${b.reference}`} className="what">
        <div className="jroute">
          <span>{place(b.journey.pickup)}</span>
          <i>→</i>
          <span>{place(b.journey.dropoff)}</span>
        </div>
        <div className="jmeta">
          <span className="ref mono">{b.reference}</span>
          <span>{b.customer.name}</span>
          <span>
            {vehicleLabel(b.journey.vehicleClass)} · {b.journey.passengers} pax
          </span>
          <span className="mono">{money(b.price.finalPence)}</span>
          {show === "driver" && b.driver && <span className="soft">Driver: {b.driver.name}</span>}
          {show === "relative" && <span className="soft">{relative(b.journey.pickupAt)}</span>}
        </div>
      </Link>
      <div className="side">
        {show === "status" ? <StatusBadge status={b.status} /> : <PaymentBadge status={b.payment.status} />}
        {action}
      </div>
    </div>
  );
}
