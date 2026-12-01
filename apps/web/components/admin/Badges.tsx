import type { BookingStatus } from "@capitallanes/booking";
import { PAYMENT_LABEL, STATUS_LABEL } from "@/lib/admin/format";
import type { LicenceStatus } from "@/lib/admin/types";

export function StatusBadge({ status }: { status: BookingStatus }) {
  return <span className={`badge b-${status}`}>{STATUS_LABEL[status]}</span>;
}

export function PaymentBadge({ status }: { status: string }) {
  return <span className={`pay ${status === "paid" ? "paid" : ""}`}>{PAYMENT_LABEL[status] ?? status}</span>;
}

export function LicenceBadges({ l }: { l: LicenceStatus }) {
  if (!l.expired.length && !l.expiring.length) return <span className="sub">Up to date</span>;
  return (
    <span style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
      {l.expired.map((x) => (
        <span key={x} className="warn bad">
          {x} expired
        </span>
      ))}
      {l.expiring.map((x) => (
        <span key={x.label} className="warn" title={x.date}>
          {x.label} expires {x.date}
        </span>
      ))}
    </span>
  );
}

