import Link from "next/link";
import { AdminAuthShell } from "@/components/admin-shell";

export default function AdminRecoverPage() {
  return (
    <AdminAuthShell title="Recuperar senha" description="Solicite um link de recuperação ao administrador responsável pelo seu acesso.">
      <p className="auth-body">Após receber o link, abra-o no navegador para definir sua nova senha.</p>
      <Link className="subtle-link" href="/admin/login">Voltar ao login</Link>
    </AdminAuthShell>
  );
}
