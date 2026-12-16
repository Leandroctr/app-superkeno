import { AdminAuthShell } from "@/components/admin-shell";

export default function Layout({ children }: { children: React.ReactNode }) {
  return <AdminAuthShell title="Confirme seu acesso" description="Use o aplicativo autenticador para verificar sua identidade.">{children}</AdminAuthShell>;
}
