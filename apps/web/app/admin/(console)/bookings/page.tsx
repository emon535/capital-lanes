import Link from "next/link";
import { AutoRefresh } from "@/components/admin/AutoRefresh";
import { PaymentBadge, StatusBadge } from "@/components/admin/Badges";
import { RowLink } from "@/components/admin/RowLink";
import { listBookings } from "@/lib/admin/data";
import { dayLabel, londonDayRange, londonTime, money, place, ukPhone, vehicleLabel } from "@/lib/admin/format";

export const metadata = { title: "Bookings" };

const PAGE = 50;
const CLOSE_AFTER_MS = 3 * 3600_000;

type View = { title: string; sub: string; query: () => Parameters<typeof listBookings>[0] };

const VIEWS: Record<string, View> = {
  all: { title: "All bookings", sub: "Newest first", query: () => ({ sort: "-created" }) },
  requested: { title: "To confirm", sub: "Website requests waiting for a yes", query: () => ({ status: "requested", sort: "pickup" }) },
  unassigned: {
    title: "Unassigned",
    sub: "Confirmed, no driver yet, soonest first",
    query: () => ({ status: "confirmed", from: new Date().toISOString(), sort: "pickup" }),
  },
  today: { title: "Today", sub: "Every job picking up today (London)", query: () => ({ ...londonDayRange(0), status: "requested,confirmed,assigned,completed,no_show", sort: "pickup" }) },
  tomorrow: { title: "Tomorrow", sub: "Plan ahead", query: () => ({ ...londonDayRange(1), status: "requested,confirmed,assigned", sort: "pickup" }) },
  upcoming: { title: "Upcoming", sub: "Open jobs from now on", query: () => ({ from: new Date().toISOString(), status: "requested,confirmed,assigned", sort: "pickup" }) },
  unpaid: { title: "Awaiting payment", sub: "Confirmed or assigned, no payment taken", query: () => ({ payment: "unpaid", sort: "pickup" }) },
  toclose: {
    title: "To close",
    sub: "Assigned jobs more than 3 hours past pick-up",
    query: () => ({ status: "assigned", to: new Date(Date.now() - CLOSE_AFTER_MS).toISOString(), sort: "pickup" }),
  },
  past: { title: "Past", sub: "Most recent first", query: () => ({ to: new Date().toISOString(), sort: "-pickup" }) },
  cancelled: { title: "Cancelled", sub: "Newest first", query: () => ({ status: "cancelled,no_show", sort: "-created" }) },
};

const CHIPS: [string, string][] = [
  ["requested", "To confirm"],
  ["unassigned", "Unassigned"],
  ["today", "Today"],
  ["tomorrow", "Tomorrow"],
  ["upcoming", "Upcoming"],
  ["unpaid", "Awaiting payment"],
  ["toclose", "To close"],
  ["past", "Past"],
  ["cancelled", "Cancelled"],
  ["all", "All"],
];

export default async function Bookings({ searchParams }: { searchParams: Promise<{ view?: string; q?: string; page?: string }> }) {
  const sp = await searchParams;
  const q = sp.q?.trim() ?? "";
  const searching = q.length >= 2;
  const viewKey = searching ? "all" : sp.view && VIEWS[sp.view] ? sp.view : "all";
  const view = VIEWS[viewKey]!;
  const page = Math.max(0, Number(sp.page) || 0);
  const rows = await listBookings({ ...(searching ? { sort: "-created" as const } : view.query()), q: searching ? q : undefined, limit: PAGE + 1, offset: page * PAGE });
  const more = rows.length > PAGE;
  const shown = rows.slice(0, PAGE);
  const href = (over: Record<string, string | number | undefined>) => {
    const p = new URLSearchParams();
    const merged = { view: viewKey === "all" ? undefined : viewKey, q: q || undefined, ...over };
    for (const [k, v] of Object.entries(merged)) if (v !== undefined && v !== "" && String(v) !== "0") p.set(k, String(v));
    return `/admin/bookings${p.size ? `?${p}` : ""}`;
  };

  return (
    <>
      <AutoRefresh seconds={90} />
      <div className="adm-top">
        <div>
          <h1>{searching ? `Search: “${q}”` : view.title}</h1>
          <div className="sub">{searching ? "Reference, name, email or phone" : view.sub}</div>
        </div>
      </div>

      <form className="filters" action="/admin/bookings">
        <input className="in" type="search" name="q" defaultValue={q} placeholder="Search ref, name, email, phone…" aria-label="Search bookings" />
        {!searching && viewKey !== "all" && <input type="hidden" name="view" value={viewKey} />}
        <div className="chips">
          {CHIPS.map(([k, label]) => (
            <Link key={k} className="chip" href={k === "all" ? "/admin/bookings" : `/admin/bookings?view=${k}`} aria-current={!searching && k === viewKey ? "true" : undefined}>
              {label}
            </Link>
          ))}
        </div>
      </form>

      <section className="panel">
        {shown.length === 0 ? (
          <div className="panel-empty">{searching ? "No bookings match." : "Nothing here right now."}</div>
        ) : (
          <div className="tbl-wrap">
            <table className="tbl">
              <thead>
                <tr>
                  <th>Pick-up</th>
                  <th>Journey</th>
                  <th>Customer</th>
                  <th>Car</th>
                  <th>Fare</th>
                  <th>Status</th>
                  <th>Driver</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((b) => (
                  <RowLink key={b.id} href={`/admin/bookings/${b.reference}`}>
                    <td className="mono" style={{ whiteSpace: "nowrap" }}>
                      <div style={{ fontWeight: 600, fontSize: 15 }}>{londonTime(b.journey.pickupAt)}</div>
                      <div className="sub">{dayLabel(b.journey.pickupAt)}</div>
                    </td>
                    <td className="jroute">
                      <div>{place(b.journey.pickup)}</div>
                      <div className="sub">→ {place(b.journey.dropoff)}</div>
                      <div className="sub mono">
                        <Link href={`/admin/bookings/${b.reference}`}>{b.reference}</Link>
                      </div>
                    </td>
                    <td>
                      <div>{b.customer.name}</div>
                      <div className="sub mono">{ukPhone(b.customer.phone)}</div>
                    </td>
                    <td style={{ whiteSpace: "nowrap" }}>
                      <div>{vehicleLabel(b.journey.vehicleClass)}</div>
                      <div className="sub">
                        {b.journey.passengers} pax{b.extra.bags ? ` · ${b.extra.bags} ${b.extra.bags === 1 ? "bag" : "bags"}` : ""}
                      </div>
                    </td>
                    <td className="mono" style={{ whiteSpace: "nowrap" }}>
                      <div>{money(b.price.finalPence)}</div>
                      <PaymentBadge status={b.payment.status} />
                    </td>
                    <td>
                      <StatusBadge status={b.status} />
                    </td>
                    <td>{b.driver ? <div>{b.driver.name}</div> : <span className="sub">—</span>}{b.driver?.vehicleReg && <div className="sub mono">{b.driver.vehicleReg}</div>}</td>
                  </RowLink>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {(page > 0 || more) && (
          <div className="pager">
            <span>
              {page * PAGE + 1}–{page * PAGE + shown.length}
            </span>
            <span style={{ display: "flex", gap: 8 }}>
              {page > 0 && (
                <Link className="b sm quiet" href={href({ page: page - 1 })}>
                  Previous
                </Link>
              )}
              {more && (
                <Link className="b sm quiet" href={href({ page: page + 1 })}>
                  Next
                </Link>
              )}
            </span>
          </div>
        )}
      </section>
    </>
  );
}
