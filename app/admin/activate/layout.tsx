import { AdminAuthShell } from "@/components/admin-shell";

export default function Layout({ children }: { children: React.ReactNode }) {
  return <AdminAuthShell title="Ative seu acesso" description="Configure a senha para acessar a administração.">{children}</AdminAuthShell>;
}
