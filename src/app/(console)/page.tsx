"use client";
import Link from "next/link";
import { AlertTriangle, Banknote, Camera, ClipboardCheck, PlusCircle, Truck } from "lucide-react";
import { useApi } from "@/components/data";
import { ago, inr, inrTight } from "@/components/format";
import { CaseLink, Empty, PageHead, Panel, Skeleton } from "@/components/ui";

interface Item { id: string; orderRef: string; customerName?: string; actionSummary: string; amount: number; updatedAt: string; waitingOn?: string }
interface Overview {
  total: number;
  decisions: { approve: number; reject: number; hold: number; escalate: number };
  autoResolved: number;
  money: { refunded: number; awaitingTransfer: number };
  attention: { lead: Item[]; failed: Item[]; transfer: Item[]; customer: Item[]; courier: Item[]; inProgress: Item[] };
  activity: { caseId: string; orderRef: string; at: string; event: string; detail?: string }[];
}

const WORK = [
  { key: "lead", title: "Approve exceptions", sub: "Refunds over ₹2,000 and repeat missing-item claims", icon: ClipboardCheck, color: "var(--indigo)", wash: "var(--indigo-wash)", href: "/approvals" },
  { key: "failed", title: "Retry failed actions", sub: "The store or courier refused an action", icon: AlertTriangle, color: "var(--crimson)", wash: "var(--crimson-wash)", href: "/cases?view=failed" },
  { key: "transfer", title: "Pay COD refunds", sub: "Bank details collected, transfer reference needed", icon: Banknote, color: "var(--ochre)", wash: "var(--ochre-wash)", href: "/approvals" },
  { key: "customer", title: "Chase customers", sub: "Waiting for a photo or an identity check", icon: Camera, color: "var(--ochre)", wash: "var(--ochre-wash)", href: "/cases?view=waiting" },
  { key: "courier", title: "Watch the courier", sub: "Parcels returning, or tracking unreachable; these move by themselves", icon: Truck, color: "var(--ink-2)", wash: "var(--mineral)", href: "/cases?view=waiting" },
] as const;

export default function OverviewPage() {
  const { data, loading } = useApi<Overview>("/api/overview", 10000);
  const d = data?.decisions;
  const total = data?.total || 0;
  const pct = (n: number) => (total ? (n / total) * 100 : 0);

  return (
    <>
      <PageHead title="Overview" sub="What needs a person right now, and what the console handled by itself.">
        <Link href="/cases/new" className="btn btn-primary"><PlusCircle size={16} /> New case</Link>
      </PageHead>

      <div className="split">
        <div className="stack">
          <Panel title="Needs a person" pad={false} note={data ? `${WORK.reduce((a, w) => a + data.attention[w.key].length, 0)} open` : undefined}>
            {loading && !data ? <div className="panel-pad"><Skeleton /></div> : (
              <div className="worklist">
                {WORK.map(w => {
                  const items = data?.attention[w.key] || [];
                  return (
                    <Link key={w.key} href={w.href} className="work-row">
                      <span className="work-icon" style={{ background: w.wash, color: w.color }}><w.icon size={18} /></span>
                      <span>
                        <div className="work-title">{w.title}</div>
                        <div className="work-sub">{items.length ? items.slice(0, 3).map(i => `${i.id} (${i.orderRef})`).join(", ") + (items.length > 3 ? ` and ${items.length - 3} more` : "") : w.sub}</div>
                      </span>
                      <span className={`work-n ${items.length ? "" : "work-n-zero"}`}>{items.length}</span>
                    </Link>
                  );
                })}
              </div>
            )}
          </Panel>

          <Panel title="Recent activity" pad={false}>
            {!data ? <div className="panel-pad"><Skeleton lines={5} /></div> : data.activity.length === 0 ? (
              <Empty title="No cases yet">Start with <Link href="/cases/new">a new case</Link>; every decision and action shows up here.</Empty>
            ) : (
              <ul className="feed">
                {data.activity.map((a, i) => (
                  <li key={i} className="feed-item">
                    <span className="feed-time">{ago(a.at)}</span>
                    <span><CaseLink id={a.caseId} /> <span className="muted">{a.orderRef}</span><div>{a.event}</div></span>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </div>

        <div className="stack">
          <Panel title="Decisions">
            {!data ? <Skeleton /> : (
              <>
                <div className="figure-row" style={{ marginBottom: 16 }}>
                  <div className="figure"><span className="figure-value">{total}</span><span className="figure-label">cases</span></div>
                  <div className="figure"><span className="figure-value">{total ? Math.round((data.autoResolved / total) * 100) : 0}%</span><span className="figure-label">closed without a person</span></div>
                </div>
                <div className="split-bar" role="img" aria-label={`Approved ${d!.approve}, rejected ${d!.reject}, on hold ${d!.hold}, with team lead ${d!.escalate}`}>
                  <span style={{ width: `${pct(d!.approve)}%`, background: "var(--rosemary)" }} />
                  <span style={{ width: `${pct(d!.reject)}%`, background: "var(--crimson)" }} />
                  <span style={{ width: `${pct(d!.hold)}%`, background: "var(--ochre)" }} />
                  <span style={{ width: `${pct(d!.escalate)}%`, background: "var(--indigo)" }} />
                </div>
                <div className="legend">
                  <span className="legend-item"><span className="legend-swatch" style={{ background: "var(--rosemary)" }} />Approved {d!.approve}</span>
                  <span className="legend-item"><span className="legend-swatch" style={{ background: "var(--crimson)" }} />Rejected {d!.reject}</span>
                  <span className="legend-item"><span className="legend-swatch" style={{ background: "var(--ochre)" }} />On hold {d!.hold}</span>
                  <span className="legend-item"><span className="legend-swatch" style={{ background: "var(--indigo)" }} />With team lead {d!.escalate}</span>
                </div>
              </>
            )}
          </Panel>

          <Panel title="Money">
            {!data ? <Skeleton lines={2} /> : (
              <div className="figure-row">
                <div className="figure"><span className="figure-value">{inrTight(data.money.refunded)}</span><span className="figure-label">refunded through the console</span></div>
                <div className="figure"><span className="figure-value">{inrTight(data.money.awaitingTransfer)}</span><span className="figure-label">COD refunds to transfer</span></div>
              </div>
            )}
            <p className="small muted" style={{ margin: "14px 0 0" }}>Refunds never exceed what a customer paid on an order; every refund is checked against the store and earlier claims first.</p>
          </Panel>

          {!!data?.attention.inProgress.length && (
            <Panel title="Waiting on the courier to finish" pad={false}>
              <ul className="feed">
                {data.attention.inProgress.map(i => (
                  <li key={i.id} className="feed-item"><CaseLink id={i.id} /><span>{i.actionSummary}{i.amount ? <span className="muted">, {inr(i.amount)}</span> : null}</span></li>
                ))}
              </ul>
            </Panel>
          )}
        </div>
      </div>
    </>
  );
}
