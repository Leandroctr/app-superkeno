import Link from "next/link";
import type { CSSProperties } from "react";
import { AdminThemeToggle } from "@/components/admin-theme";
import { AdminBrand } from "@/components/admin-brand";
import { getAdminBrand } from "@/lib/admin-brand.server";
import { getCurrentAdmin } from "@/lib/admin-identity.server";

type Section = "dashboard" | "notifications" | "vip" | "settings";

const nav = [
  ["dashboard", "/admin", "Visão geral", "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z"],
  ["notifications", "/admin?view=notifications", "Notificações", "M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4"],
  ["vip", "/admin?view=vip", "Clube VIP", "m12 2 3 6 7 1-5 5 1 7-6-3-6 3 1-7-5-5 7-1z"],
  ["settings", "/admin/settings", "Configurações", "M4 6h16M4 12h16M4 18h16M8 3v6m8 0v6m-7 0v6"],
] as const;

export async function AdminShell({ section, title, description, children }: {
  section: Section; title: string; description?: string; children: React.ReactNode;
}) {
  const [brand, verifiedAdmin] = await Promise.all([getAdminBrand(), getCurrentAdmin()]);
  return (
    <div className="shell" style={{ "--brand": brand.color, "--on-brand": brand.foreground } as CSSProperties}>
      <aside className="sidebar">
        <Link className="rail-brand" href="/admin" aria-label={brand.name}><AdminBrand {...brand} /></Link>
        <nav aria-label="Navegação administrativa">
          {nav.map(([id, href, label, path]) => (
            <Link key={id} href={href} title={label} aria-label={label} aria-current={section === id ? "page" : undefined}>
              <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d={path} /></svg>
              <span>{label}</span>
            </Link>
          ))}
        </nav>
        <form className="exit" action="/api/admin/logout" method="post">
          <button type="submit">Sair</button>
        </form>
      </aside>
      <div className="workspace">
        <header className="topbar">
          <AdminBrand {...brand} />
          <div className="top-actions">
            {verifiedAdmin && <span className="mfa-badge">MFA verificado</span>}
            <AdminThemeToggle />
            <Link className="top-link" href="/">Ver PWA</Link>
            <Link className="primary" href="/admin?view=notifications#nova-campanha">Novo push</Link>
            <form className="mobile-exit" action="/api/admin/logout" method="post"><button type="submit">Sair</button></form>
          </div>
        </header>
        <main className="admin-content">
          <div className="title-row"><h1>{title}</h1>{description ? <p>{description}</p> : null}</div>
          {children}
        </main>
      </div>
    </div>
  );
}

export async function AdminAuthShell({ title, description, children }: {
  title: string; description: string; children: React.ReactNode;
}) {
  const brand = await getAdminBrand();
  return (
    <div className="auth-shell" style={{ "--brand": brand.color, "--on-brand": brand.foreground } as CSSProperties}>
      <aside className="auth-side">
        <AdminBrand {...brand} />
        <div><h2>Gestão do seu PWA</h2><p>Acompanhe campanhas, inscrições e configurações da marca em um só painel.</p></div>
      </aside>
      <main className="auth-main">
        <div className="auth-card">
          <div className="auth-header"><AdminBrand {...brand} /><AdminThemeToggle /></div>
          <h1>{title}</h1><p>{description}</p>
          {children}
        </div>
      </main>
    </div>
  );
}
