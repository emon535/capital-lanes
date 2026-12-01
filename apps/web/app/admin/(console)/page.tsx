import Link from "next/link";
import { AutoRefresh } from "@/components/admin/AutoRefresh";

import { QuickStatus } from "@/components/admin/Forms";
import { JobRow } from "@/components/admin/JobRow";
import { getMe, getSummary } from "@/lib/admin/data";
import { actorLabel, londonTime, longDate, money, STATUS_LABEL } from "@/lib/admin/format";
import type { Summary } from "@/lib/admin/types";

export const metadata = { title: "Overview" };

function greeting(now: Date) {
  const h = Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", hour: "numeric", hourCycle: "h23" }).format(now));
  return h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
}

function activityText(a: Summary["activity"][number]) {
  if (a.type === "created") return "New booking request";
  if (a.type === "status_changed") return a.toStatus === "assigned" && a.data?.driver ? `Assigned to ${a.data.driver.name}` : `→ ${STATUS_LABEL[a.toStatus!]}`;
  if (a.type === "note") return "Note added";
  if (a.type === "driver_changed") return `Driver changed to ${a.data?.driver?.name ?? "?"}`;
  if (a.type === "payment") return a.data?.action === "link_created" ? `Payment link ${a.data.amount ?? ""}` : "Payment update";
  return a.type;
}

function Panel({ title, count, hot, href, children, empty }: { title: string; count?: number; hot?: boolean; href?: string; children: React.ReactNode; empty: string }) {
  const has = Array.isArray(children) ? children.length > 0 : Boolean(children);
  return (
    <section className="panel">
      <div className="panel-h">
        <h2>
          {title}
          {count !== undefined && <span className={`pill ${hot && count ? "hot" : ""}`}>{count}</span>}
        </h2>
        {href && <Link href={href}>View all</Link>}
      </div>
      {has ? <div className="jobs">{children}</div> : <div className="panel-empty">{empty}</div>}
    </section>
  );
}

export default async function Overview() {
  const [me, s] = await Promise.all([getMe(), getSummary()]);
  const c = s.counts;
  const now = new Date(s.now);
  const first = me?.name.split(" ")[0] ?? "";
  const kpis = [
    { n: c.needsConfirmation, l: "To confirm", s: "Booking requests", href: "/admin/bookings?view=requested", act: c.needsConfirmation > 0 },
    { n: c.unassigned, l: "Unassigned", s: `${c.unassignedUrgent} in the next 48 h`, href: "/admin/bookings?view=unassigned", act: c.unassignedUrgent > 0 },
    { n: c.today, l: "Today", s: "Jobs on the road", href: "/admin/bookings?view=today" },
    { n: c.next7Days, l: "Next 7 days", s: `${money(c.revenueNext7DaysPence)} confirmed`, href: "/admin/bookings?view=upcoming" },
    { n: c.awaitingPayment, l: "Awaiting payment", s: "Confirmed, not paid", href: "/admin/bookings?view=unpaid" },
    { n: c.toClose, l: "To close", s: "Finished? Mark them", href: "/admin/bookings?view=toclose", act: c.toClose > 0 },
  ];

  return (
    <>
      <AutoRefresh seconds={60} />
      <div className="adm-top">
        <div>
          <h1>
            {greeting(now)}
            {first && `, ${first}`}
          </h1>
          <div className="sub">
            {longDate(s.now)} · {c.bookedToday} new {c.bookedToday === 1 ? "booking" : "bookings"} today
          </div>
        </div>
        <span className="adm-live">Live · updated {londonTime(s.now)}</span>
      </div>

      <div className="kpis">
        {kpis.map((k) => (
          <Link key={k.l} href={k.href} className={`kpi ${k.act ? "act" : ""}`}>
            <div className="n mono">{k.n}</div>
            <div className="l">{k.l}</div>
            <div className="s">{k.s}</div>
          </Link>
        ))}
      </div>

      <div className="grid2">
        <div className="stack">
          <Panel title="Needs confirming" count={c.needsConfirmation} hot href="/admin/bookings?view=requested" empty="No requests waiting. New website bookings land here.">
            {s.needsConfirmation.slice(0, 8).map((b) => (
              <JobRow key={b.id} b={b} show="relative" action={<QuickStatus refId={b.reference} to="confirmed" rowVersion={b.rowVersion} label="Confirm" gold />} />
            ))}
          </Panel>
          <Panel title="Confirmed, no driver yet" count={c.unassigned} hot={c.unassignedUrgent > 0} href="/admin/bookings?view=unassigned" empty="Every confirmed job has a driver.">
            {s.unassigned.slice(0, 8).map((b) => (
              <JobRow
                key={b.id}
                b={b}
                show="relative"
                action={
                  <Link className="b sm" href={`/admin/bookings/${b.reference}#assign`}>
                    Assign
                  </Link>
                }
              />
            ))}
          </Panel>
          {s.toClose.length > 0 && (
            <Panel title="Past pick-up, still open" count={c.toClose} hot href="/admin/bookings?view=toclose" empty="">
              {s.toClose.slice(0, 6).map((b) => (
                <JobRow key={b.id} b={b} show="driver" action={<QuickStatus refId={b.reference} to="completed" rowVersion={b.rowVersion} label="Completed" />} />
              ))}
            </Panel>
          )}
        </div>

        <div className="stack">
          <Panel title="Today's run sheet" count={c.today} href="/admin/bookings?view=today" empty="Nothing booked for today.">
            {s.today.map((b) => (
              <JobRow key={b.id} b={b} />
            ))}
          </Panel>
          <Panel title="Awaiting payment" count={c.awaitingPayment} href="/admin/bookings?view=unpaid" empty="Nothing outstanding.">
            {s.awaitingPayment.slice(0, 6).map((b) => (
              <JobRow key={b.id} b={b} show="driver" />
            ))}
          </Panel>
          <section className="panel">
            <div className="panel-h">
              <h2>Recent activity</h2>
            </div>
            {s.activity.length ? (
              <div className="panel-b timeline">
                {s.activity.map((a) => (
                  <div key={a.id} className="tl">
                    <span className={`d ${a.type === "status_changed" ? "st" : a.type === "note" ? "nt" : ""}`} />
                    <div>
                      <div className="t">
                        <Link href={`/admin/bookings/${a.reference}`} className="mono soft">
                          {a.reference}
                        </Link>{" "}
                        {activityText(a)}

                      </div>
                      <div className="w">
                        {a.leadName} · {actorLabel(a.actor)} · {londonTime(a.at)}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="panel-empty">No activity yet.</div>
            )}
          </section>
        </div>
      </div>
    </>
  );
}
