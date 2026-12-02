"use client";

import { Moon, Sun } from "lucide-react";
import { useSyncExternalStore } from "react";
import { themeStorageKey } from "@/lib/theme";

const themeChanged = "qevanta:themechange";
const isLight = () => document.documentElement.dataset.theme === "light";
const serverIsLight = () => false;

function applyTheme(light: boolean) {
  if (light) document.documentElement.dataset.theme = "light";
  else delete document.documentElement.dataset.theme;
}

function subscribe(callback: () => void) {
  function syncStorage(event: StorageEvent) {
    if (event.key !== themeStorageKey && event.key !== null) return;
    applyTheme(event.newValue === "light");
    callback();
  }
  window.addEventListener(themeChanged, callback);
  window.addEventListener("storage", syncStorage);
  return () => {
    window.removeEventListener(themeChanged, callback);
    window.removeEventListener("storage", syncStorage);
  };
}

export function ThemeToggle() {
  const light = useSyncExternalStore(subscribe, isLight, serverIsLight);

  function toggle() {
    const nextIsLight = !isLight();
    applyTheme(nextIsLight);
    try {
      localStorage.setItem(themeStorageKey, nextIsLight ? "light" : "dark");
    } catch {
      // The current tab can still change themes when storage is unavailable.
    }
    window.dispatchEvent(new Event(themeChanged));
  }

  return (
    <button className="theme-toggle" type="button" aria-label="Light mode"
      aria-pressed={light} title={light ? "Switch to dark mode" : "Switch to light mode"}
      onClick={toggle}>
      <Sun size={19} className="theme-toggle-sun" aria-hidden />
      <Moon size={19} className="theme-toggle-moon" aria-hidden />
    </button>
  );
}
