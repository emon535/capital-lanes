"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";

export interface NavItem {
  href: string;
  label: string;
  count?: number;
}

function isCurrent(href: string, path: string, search: URLSearchParams) {
  const [p, q] = href.split("?");
  if (p === "/admin") return path === "/admin";
  if (p === "/admin/drivers") return path.startsWith("/admin/drivers");
  if (path !== p && !(p === "/admin/bookings" && path.startsWith("/admin/bookings/") && !q)) return false;
  const want = new URLSearchParams(q ?? "");
  const view = search.get("view") ?? "";
  return (want.get("view") ?? "") === view;
}

export function Nav({ items, variant }: { items: NavItem[]; variant: "side" | "bar" }) {
  const path = usePathname();
  const search = useSearchParams();
  return (
    <>
      {items.map((i) => (
        <Link key={i.href} href={i.href} aria-current={isCurrent(i.href, path, search) ? "page" : undefined}>
          {i.label}
          {variant === "side" && i.count !== undefined && <span className={`count ${i.count ? "" : "zero"}`}>{i.count}</span>}
        </Link>
      ))}
    </>
  );
}
