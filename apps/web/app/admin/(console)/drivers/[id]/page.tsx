import Link from "next/link";
import { notFound } from "next/navigation";
import { LicenceBadges, StatusBadge } from "@/components/admin/Badges";
import { DriverForm } from "@/components/admin/Forms";
import { setDriverActive } from "@/lib/admin/actions";
import { getDriver } from "@/lib/admin/data";
import { dayLabel, londonTime, money, place, shortDate, ukPhone, vehicleLabel, whatsappHref } from "@/lib/admin/format";
import { ApiError } from "@/lib/admin/session";
import type { DriverJob } from "@/lib/admin/types";

export const metadata = { title: "Driver" };

function Jobs({ jobs, empty }: { jobs: DriverJob[]; empty: string }) {
  if (!jobs.length) return <div className="panel-empty">{empty}</div>;
  return (
    <div className="jobs narrow">
      {jobs.map((j) => (
        <Link key={j.reference} href={`/admin/bookings/${j.reference}`} className="job">
          <span className="when">
            <b className="mono">{londonTime(j.pickupAt)}</b>
            <span>{dayLabel(j.pickupAt)}</span>
          </span>
          <span className="what">
            <span className="jroute">
              <span>{place(j.pickup)}</span>
              <i>→</i>
              <span>{place(j.dropoff)}</span>
            </span>
            <span className="jmeta">
              <span className="ref mono">{j.reference}</span>
              <span>{j.leadName}</span>
              <span>{vehicleLabel(j.vehicleClass)}</span>
              <span className="mono">{money(j.finalPence)}</span>
            </span>
          </span>
          <span className="side">
            <StatusBadge status={j.status} />
          </span>
        </Link>
      ))}
    </div>
  );
}

export default async function DriverPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ saved?: string }> }) {
  const { id } = await params;
  const { saved } = await searchParams;
  let d;
  try {
    d = await getDriver(id);
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) notFound();
    throw err;
  }
  const dr = d.driver;
  return (
    <>
      <div className="adm-top">
        <div>
          <div className="sub" style={{ marginBottom: 6 }}>
            <Link href="/admin/drivers" className="gold">
              ← Drivers
            </Link>
          </div>
          <h1 style={{ display: "flex", alignItems: "center", gap: 14, flexWrap: "wrap" }}>
            {dr.name}
            {!dr.active && <span className="badge b-cancelled">Inactive</span>}
          </h1>
          <div className="sub">
            {ukPhone(dr.phone)}
            {dr.vehicleReg && ` · ${dr.vehicleReg}`}
            {dr.vehicleClass && ` · ${vehicleLabel(dr.vehicleClass)}`} · added {shortDate(dr.createdAt)}
            {saved && <span className="gold"> · Saved</span>}
          </div>
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <a className="b sm" href={`tel:${dr.phone}`}>
            Call
          </a>
          <a className="b sm" href={whatsappHref(dr.phone)} target="_blank" rel="noopener noreferrer">
            WhatsApp
          </a>
          <form action={setDriverActive}>
            <input type="hidden" name="id" value={dr.id} />
            <input type="hidden" name="active" value={dr.active ? "0" : "1"} />
            <button className="b sm quiet" type="submit">
              {dr.active ? "Mark inactive" : "Reactivate"}
            </button>
          </form>
        </div>
      </div>

      <div className="detail">
        <DriverForm driver={dr} />
        <div className="stack">
          <section className="panel">
            <div className="panel-h">
              <h2>Licences</h2>
            </div>
            <div className="panel-b">
              <LicenceBadges l={d.licences} />
              <p className="muted" style={{ fontSize: 12, marginTop: 10 }}>
                Expired licences block assignment to jobs after the expiry date. Warnings start 30 days before.
              </p>
            </div>
          </section>
          <section className="panel">
            <div className="panel-h">
              <h2>
                Upcoming jobs <span className="pill">{d.upcoming.length}</span>
              </h2>
            </div>
            <Jobs jobs={d.upcoming} empty="No jobs assigned." />
          </section>
          <section className="panel">
            <div className="panel-h">
              <h2>Recent jobs</h2>
            </div>
            <Jobs jobs={d.recent} empty="No past jobs yet." />
          </section>
        </div>
      </div>
    </>
  );
}
