import { formatLondonDate, londonLocalToInstant, londonParts, type BookingStatus } from "@capitallanes/booking";
import { formatPence, VEHICLE_LABELS, type VehicleClass } from "@capitallanes/pricing";

export const money = (pence: number) => formatPence(pence);
export const vehicleLabel = (v: string) => VEHICLE_LABELS[v as VehicleClass] ?? v;

export const STATUS_LABEL: Record<BookingStatus, string> = {
  requested: "Needs confirming",
  confirmed: "Confirmed",
  assigned: "Driver assigned",
  completed: "Completed",
  no_show: "No-show",
  cancelled: "Cancelled",
};

/** Button wording for moving to a status. */
export const ACTION_LABEL: Record<BookingStatus, string> = {
  requested: "Back to request",
  confirmed: "Confirm booking",
  assigned: "Assign driver",
  completed: "Mark completed",
  no_show: "Passenger no-show",
  cancelled: "Cancel booking",
};

export const PAYMENT_LABEL: Record<string, string> = {
  pending: "Not paid",
  link_sent: "Link created",
  paid: "Paid",
  failed: "Failed",
  refunded: "Refunded",
};

const at = (iso: string) => new Date(iso);
export const londonTime = (iso: string) => londonParts(at(iso)).time;
export const londonDate = (iso: string) => londonParts(at(iso)).date;

/** "Tue 1 Dec" */
export function shortDate(iso: string) {
  return at(iso).toLocaleDateString("en-GB", { timeZone: "Europe/London", weekday: "short", day: "numeric", month: "short" });
}
export const longDate = (iso: string) => formatLondonDate(at(iso));

/** "Today", "Tomorrow", "Yesterday" or "Tue 1 Dec", relative to London today. */
export function dayLabel(iso: string, now = new Date()) {
  const d = londonDate(iso);
  const today = londonParts(now).date;
  const shift = (n: number) => londonParts(new Date(londonLocalToInstant(today, "12:00")!.getTime() + n * 86400_000)).date;
  if (d === today) return "Today";
  if (d === shift(1)) return "Tomorrow";
  if (d === shift(-1)) return "Yesterday";
  return shortDate(iso);
}

/** "in 3 h", "25 min ago" */
export function relative(iso: string, now = new Date()) {
  const diff = at(iso).getTime() - now.getTime();
  const m = Math.round(Math.abs(diff) / 60000);
  const txt = m < 60 ? `${m} min` : m < 48 * 60 ? `${Math.round(m / 60)} h` : `${Math.round(m / 1440)} days`;
  return diff >= 0 ? `in ${txt}` : `${txt} ago`;
}

/** Strip the trailing ", UK" etc. and keep addresses readable in tables. */
export const place = (p: { text: string; postcode?: string }) => p.text.replace(/, (UK|United Kingdom)$/i, "");

export const actorLabel = (a: string) => (a.startsWith("admin:") ? a.slice(6) : a === "web" ? "Website" : a);

/** UK mobile/landline for display from E.164. */
export function ukPhone(e164: string) {
  if (!e164.startsWith("+44")) return e164;
  const n = "0" + e164.slice(3);
  return n.startsWith("07") ? `${n.slice(0, 5)} ${n.slice(5)}` : n.startsWith("020") ? `${n.slice(0, 3)} ${n.slice(3, 7)} ${n.slice(7)}` : n;
}
export const whatsappHref = (e164: string) => `https://wa.me/${e164.replace(/\D/g, "")}`;

/** London day [start, end) as ISO strings, `offset` days from today. */
export function londonDayRange(offset = 0, days = 1, now = new Date()) {
  const today = londonParts(now).date;
  const noon = londonLocalToInstant(today, "12:00")!.getTime();
  const d0 = londonParts(new Date(noon + offset * 86400_000)).date;
  const d1 = londonParts(new Date(noon + (offset + days) * 86400_000)).date;
  return { from: londonLocalToInstant(d0, "00:00")!.toISOString(), to: londonLocalToInstant(d1, "00:00")!.toISOString() };
}
