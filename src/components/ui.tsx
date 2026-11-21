import { Inbox, Info } from "lucide-react";
import type { ReactNode } from "react";
export function DemoNote({ children }: { children?: ReactNode }) {
  return (
    <p className="demo-note">
      <Info size={16} />
      <span>
        {children ??
          "Sample data. Actions are simulated on this device. No bookings or notifications are sent."}
      </span>
    </p>
  );
}
export function EmptyState({
  title,
  children,
}: {
  title: string;
  children?: ReactNode;
}) {
  return (
    <div className="empty-state">
      <Inbox size={30} />
      <h3>{title}</h3>
      {children}
    </div>
  );
}
