import type { ReactNode } from "react";

export default function OwnerLayout({ children }: { children: ReactNode }) {
  return <div className="owner-layout">{children}</div>;
}
