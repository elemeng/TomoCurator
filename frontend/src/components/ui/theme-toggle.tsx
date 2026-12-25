"use client";

import { useEffect, useState } from "react";
import {
  ThemeSwitch,
  type Theme,
} from "@/components/arc/theme-switch/theme-switch";

const STORAGE_KEY = "arc-theme";

/** Toggles ARC UI light/dark themes via `data-theme` on `<html>`. */
export function ThemeToggle() {
  const [theme, setTheme] = useState<Theme>("dark");

  useEffect(() => {
    const saved = localStorage.getItem(STORAGE_KEY);
    const next: Theme = saved === "light" ? "light" : "dark";
    setTheme(next);
    document.documentElement.setAttribute("data-theme", next);
  }, []);

  return (
    <ThemeSwitch
      theme={theme}
      iconOnly
      label="Toggle color theme"
      onThemeChange={(next) => {
        setTheme(next);
        document.documentElement.setAttribute("data-theme", next);
        localStorage.setItem(STORAGE_KEY, next);
      }}
    />
  );
}
