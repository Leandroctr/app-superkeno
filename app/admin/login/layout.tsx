import { AdminAuthShell } from "@/components/admin-shell";

export default function Layout({ children }: { children: React.ReactNode }) {
  return <AdminAuthShell title="Acesse seu painel" description="Entre para administrar sua marca.">{children}</AdminAuthShell>;
}
