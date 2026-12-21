"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ClipboardCheck, Inbox, LayoutGrid, PackageSearch, Plug, PlusCircle, Sprout } from "lucide-react";
import { HealthProvider, ToastProvider, useApi, useHealth } from "./data";

const NAV = [
  { href: "/", label: "Overview", icon: LayoutGrid },
  { href: "/cases/new", label: "New case", icon: PlusCircle },
  { href: "/cases", label: "Cases", icon: Inbox },
  { href: "/approvals", label: "Approvals", icon: ClipboardCheck, count: true },
  { href: "/orders", label: "Orders", icon: PackageSearch },
  { href: "/integrations", label: "Integrations", icon: Plug },
];

function isActive(path: string, href: string) {
  if (href === "/") return path === "/";
  if (href === "/cases") return path === "/cases" || (path.startsWith("/cases/") && path !== "/cases/new");
  return path === href || path.startsWith(`${href}/`);
}

function Side() {
  const path = usePathname();
  const { health } = useHealth();
  const { data } = useApi<{ attention: { lead: unknown[]; transfer: unknown[] } }>("/api/overview", 15000);
  const approvals = data ? data.attention.lead.length + data.attention.transfer.length : 0;
  const storeOk = health && !health.storeError;
  const courierOk = health?.courier.recentCalls.length ? health.courier.recentCalls[health.courier.recentCalls.length - 1].status < 500 && health.courier.recentCalls[health.courier.recentCalls.length - 1].status !== 0 : null;
  return (
    <aside className="side">
      <Link href="/" className="brand" aria-label="Casework home">
        <span className="brand-mark"><Sprout size={17} strokeWidth={2.2} /></span>
        <span className="brand-name">Casework</span>
      </Link>
      <nav className="nav" aria-label="Main">
        {NAV.map(n => (
          <Link key={n.href} href={n.href} className="nav-link" aria-current={isActive(path, n.href) ? "page" : undefined}>
            <n.icon size={17} strokeWidth={1.9} />
            {n.label}
            {n.count && approvals > 0 && <span className="nav-count" aria-label={`${approvals} waiting`}>{approvals}</span>}
          </Link>
        ))}
      </nav>
      <div className="side-foot">
        <span className="env"><span className={`dot ${storeOk ? "dot-ok" : health ? "dot-bad" : ""}`} />{health?.storeKind === "shopify" ? `Shopify: ${health.shopify.handle}` : health?.storeKind === "local" ? "Local store simulation" : "Store not connected"}</span>
        <span className="env"><span className={`dot ${courierOk === null ? "" : courierOk ? "dot-ok" : "dot-bad"}`} />Courier {courierOk === null ? "idle" : courierOk ? "connected" : "unreachable"}</span>
        <span className="env">{health ? `Signed in as ${health.session.role === "lead" ? "team lead" : "agent"}` : ""}</span>
        <span>Policy date {health?.today}</span>
      </div>
    </aside>
  );
}

export function Shell({ children }: { children: React.ReactNode }) {
  return (
    <ToastProvider>
      <HealthProvider>
        <div className="shell">
          <Side />
          <main className="main">{children}</main>
        </div>
      </HealthProvider>
    </ToastProvider>
  );
}
