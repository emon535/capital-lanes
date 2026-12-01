import type { BookingStatus } from "@capitallanes/booking";
import { PAYMENT_LABEL, STATUS_LABEL } from "@/lib/admin/format";

export function StatusBadge({ status }: { status: BookingStatus }) {
  return <span className={`badge b-${status}`}>{STATUS_LABEL[status]}</span>;
}

export function PaymentBadge({ status }: { status: string }) {
  return <span className={`pay ${status === "paid" ? "paid" : ""}`}>{PAYMENT_LABEL[status] ?? status}</span>;
}
