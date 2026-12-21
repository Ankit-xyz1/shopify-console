import Link from "next/link";
import type { CaseRecord } from "@/lib/db";
import { DECISION_WORD, statusDot, statusLabel } from "./format";

export function DecisionTag({ decision }: { decision: string }) {
  return <span className={`tag tag-${decision}`}>{DECISION_WORD[decision] || decision}</span>;
}

export function Status({ c }: { c: Pick<CaseRecord, "status" | "waitingOn"> }) {
  return <span className="status"><span className={`dot ${statusDot(c)}`} />{statusLabel(c)}</span>;
}

export function PageHead({ title, sub, children }: { title: string; sub?: React.ReactNode; children?: React.ReactNode }) {
  return (
    <header className="page-head">
      <div>
        <h1 className="page-title">{title}</h1>
        {sub && <p className="page-sub">{sub}</p>}
      </div>
      {children && <div className="page-head-actions">{children}</div>}
    </header>
  );
}

export function Panel({ title, note, children, pad = true, action }: { title?: string; note?: React.ReactNode; children: React.ReactNode; pad?: boolean; action?: React.ReactNode }) {
  return (
    <section className="panel">
      {title && (
        <div className="panel-head">
          <h2 className="panel-title">{title}</h2>
          {note && <span className="panel-note">{note}</span>}
          {action}
        </div>
      )}
      <div className={pad ? "panel-pad" : ""}>{children}</div>
    </section>
  );
}

export function Empty({ title, children }: { title: string; children?: React.ReactNode }) {
  return <div className="empty"><div className="empty-title">{title}</div>{children}</div>;
}

export function Notice({ kind = "info", children }: { kind?: "bad" | "warn" | "info"; children: React.ReactNode }) {
  return <div className={`notice notice-${kind}`} role={kind === "bad" ? "alert" : undefined}>{children}</div>;
}

export function Skeleton({ lines = 3 }: { lines?: number }) {
  return <div className="stack" style={{ gap: 10 }}>{Array.from({ length: lines }, (_, i) => <div key={i} className="skeleton" style={{ width: `${90 - i * 15}%` }} />)}</div>;
}

export function CaseLink({ id }: { id: string }) {
  return <Link className="feed-link" href={`/cases/${encodeURIComponent(id)}`}>{id}</Link>;
}
