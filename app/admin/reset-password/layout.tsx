import { AdminAuthShell } from "@/components/admin-shell";

export default function Layout({ children }: { children: React.ReactNode }) {
  return <AdminAuthShell title="Defina uma nova senha" description="Escolha uma senha para a sua conta administrativa.">{children}</AdminAuthShell>;
}
