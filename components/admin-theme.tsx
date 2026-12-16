"use client";

import { createContext, useContext, useState, type ReactNode } from "react";

type Theme = "light" | "dark";
const ThemeContext = createContext({ dark: false, toggle: () => {} });

export function AdminTheme({ initialTheme, children }: { initialTheme: Theme; children: ReactNode }) {
  const [theme, setTheme] = useState(initialTheme);

  function toggle() {
    const next = theme === "dark" ? "light" : "dark";
    const secure = location.protocol === "https:" ? "; Secure" : "";
    document.cookie = `admin_theme=${next}; Path=/admin; Max-Age=31536000; SameSite=Lax${secure}`;
    setTheme(next);
  }

  return (
    <ThemeContext.Provider value={{ dark: theme === "dark", toggle }}>
      <div className="admin-premium" data-theme={theme}>{children}</div>
    </ThemeContext.Provider>
  );
}

export function AdminThemeToggle() {
  const { dark, toggle } = useContext(ThemeContext);
  return <button className="theme-toggle" type="button" aria-pressed={dark} onClick={toggle}>Modo escuro</button>;
}
