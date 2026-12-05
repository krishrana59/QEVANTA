import type { ReactNode } from "react";
import "./owner.css";

export default function OwnerLayout({ children }: { children: ReactNode }) {
  return <div className="owner-layout">{children}</div>;
}
