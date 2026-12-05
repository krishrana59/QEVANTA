import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import Link from "next/link";
import { ArrowUpRight } from "lucide-react";

type Metric = { label: string; value: ReactNode; note?: string; icon: LucideIcon; tone?: string; href?: string };
export function OwnerMetrics({ items }: { items: Metric[] }) {
  return (
    <dl className="owner-metrics">
      {items.map(({ label, value, note, icon: Icon, tone, href }) => (
        <div className="owner-metric" data-linked={href ? true : undefined} key={label}>
          <span className="owner-metric-icon" data-tone={tone}><Icon size={19} aria-hidden /></span>
          <dt>{href ? <Link href={href} className="owner-metric-link">
            {label}<ArrowUpRight size={16} aria-hidden />
          </Link> : label}</dt><dd>{value}</dd>
          {note && <dd className="owner-metric-note">{note}</dd>}
        </div>
      ))}
    </dl>
  );
}

export function OwnerLoading({ label }: { label: string }) {
  return <div className="owner-loading" role="status">
    <span>{label}</span><div aria-hidden="true"><i /><i /><i /></div>
  </div>;
}

export function OwnerEmpty({ children }: { children: ReactNode }) {
  return <p className="owner-empty">{children}</p>;
}

export function OwnerStatus({ children, tone }: { children: ReactNode; tone?: string }) {
  return <span className="owner-badge" data-tone={tone}>{children}</span>;
}
