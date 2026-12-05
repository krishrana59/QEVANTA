"use client";
import { ThemeToggle } from "../theme-toggle";
import { Brand } from "../brand";

export function OwnerToolbar() {
  return (
    <header className="owner-toolbar">
      <Brand href="/owner/" />
      <ThemeToggle />
    </header>
  );
}
