import Image from "next/image";
import Link from "next/link";
import { Suspense } from "react";
import { Nav, type NavItem } from "@/components/admin/Nav";
import { signOut } from "@/lib/admin/actions";
import { getMe, getSummary } from "@/lib/admin/data";
import { redirect } from "next/navigation";

export default async function ConsoleLayout({ children }: { children: React.ReactNode }) {
  const [me, s] = await Promise.all([getMe(), getSummary()]);
  if (!me) redirect("/admin/login");
  const c = s.counts;
  const items: NavItem[] = [
    { href: "/admin", label: "Overview" },
    { href: "/admin/bookings?view=requested", label: "To confirm", count: c.needsConfirmation },
    { href: "/admin/bookings?view=unassigned", label: "Unassigned", count: c.unassigned },
    { href: "/admin/bookings?view=today", label: "Today", count: c.today },
    { href: "/admin/bookings?view=upcoming", label: "Upcoming" },
    { href: "/admin/bookings?view=unpaid", label: "Awaiting payment", count: c.awaitingPayment },
    { href: "/admin/bookings?view=past", label: "Past" },
    { href: "/admin/bookings", label: "All bookings" },
  ];
  const fleet: NavItem[] = [{ href: "/admin/drivers", label: "Drivers" }];
  return (
    <div className="adm-shell">
      <aside className="adm-side">
        <Link href="/admin" className="adm-logo">
          <Image src="/brand/logo-mark.png" alt="Capital Lane" width={710} height={512} />
          <span>Operations</span>
        </Link>
        <nav className="adm-nav" aria-label="Dashboard">
          <div className="adm-nav-label">Bookings</div>
          <Suspense>
            <Nav items={items} variant="side" />
          </Suspense>
          <div className="adm-nav-label" style={{ marginTop: 18 }}>
            Fleet
          </div>
          <Suspense>
            <Nav items={fleet} variant="side" />
          </Suspense>
        </nav>
        <div className="adm-user">
          <div>
            <div style={{ fontWeight: 600 }}>{me.name}</div>
            <div className="muted" style={{ fontSize: 12 }}>
              {me.email}
            </div>
          </div>
          <form action={signOut}>
            <button type="submit">Sign out</button>
          </form>
        </div>
      </aside>
      <div style={{ minWidth: 0 }}>
        <nav className="adm-mbar" aria-label="Dashboard">
          <Image src="/brand/logo-mark.png" alt="Capital Lane" width={710} height={512} />
          <Suspense>
            <Nav items={[...items, ...fleet]} variant="bar" />
          </Suspense>
        </nav>
        <main className="adm-main">{children}</main>
      </div>
    </div>
  );
}
