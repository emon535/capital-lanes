import Link from "next/link";
import { RowLink } from "@/components/admin/RowLink";
import { listDrivers } from "@/lib/admin/data";
import { dayLabel, londonTime, ukPhone, vehicleLabel } from "@/lib/admin/format";
import { LicenceBadges } from "@/components/admin/Badges";

export const metadata = { title: "Drivers" };

export default async function Drivers({ searchParams }: { searchParams: Promise<{ all?: string }> }) {
  const all = (await searchParams).all === "1";
  const drivers = await listDrivers(all);
  const problems = drivers.filter((d) => d.active && (d.licences.expired.length || d.licences.expiring.length)).length;
  return (
    <>
      <div className="adm-top">
        <div>
          <h1>Drivers</h1>
          <div className="sub">
            {drivers.filter((d) => d.active).length} active{problems ? ` · ${problems} with licences to renew` : ""}
          </div>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <Link className="b quiet" href={all ? "/admin/drivers" : "/admin/drivers?all=1"}>
            {all ? "Hide inactive" : "Show inactive"}
          </Link>
          <Link className="b gold" href="/admin/drivers/new">
            Add driver
          </Link>
        </div>
      </div>
      <section className="panel">
        {drivers.length === 0 ? (
          <div className="panel-empty">
            No drivers yet. <Link href="/admin/drivers/new" className="gold">Add your first driver</Link> to assign jobs from a list.
          </div>
        ) : (
          <div className="tbl-wrap">
            <table className="tbl">
              <thead>
                <tr>
                  <th>Driver</th>
                  <th>Car</th>
                  <th>Licences</th>
                  <th>Next job</th>
                  <th>Upcoming</th>
                  <th>Done</th>
                </tr>
              </thead>
              <tbody>
                {drivers.map((d) => (
                  <RowLink key={d.id} href={`/admin/drivers/${d.id}`} className={d.active ? undefined : "inactive"}>
                    <td>
                      <div style={{ fontWeight: 600 }}>
                        <Link href={`/admin/drivers/${d.id}`}>{d.name}</Link>
                        {!d.active && <span className="sub"> · inactive</span>}
                      </div>
                      <div className="sub mono">{ukPhone(d.phone)}</div>
                    </td>
                    <td>
                      <div className="mono">{d.vehicleReg ?? "—"}</div>
                      <div className="sub">{[d.vehicleDescription, d.vehicleClass && vehicleLabel(d.vehicleClass)].filter(Boolean).join(" · ")}</div>
                    </td>
                    <td>
                      <LicenceBadges l={d.licences} />
                    </td>
                    <td className="mono" style={{ whiteSpace: "nowrap" }}>
                      {d.nextPickupAt ? (
                        <>
                          <div>{londonTime(d.nextPickupAt)}</div>
                          <div className="sub">{dayLabel(d.nextPickupAt)}</div>
                        </>
                      ) : (
                        <span className="sub">—</span>
                      )}
                    </td>
                    <td className="mono">{d.upcomingJobs}</td>
                    <td className="mono">{d.completedJobs}</td>
                  </RowLink>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}
