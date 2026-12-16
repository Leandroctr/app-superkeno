import type { Metadata } from "next";
import { cookies } from "next/headers";
import { AdminTheme } from "@/components/admin-theme";
import { getAdminBrand } from "@/lib/admin-brand.server";
import "./premium.css";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const brand = await getAdminBrand();
  return { title: `Administração | ${brand.name}`, icons: { icon: brand.favicon ?? [] } };
}

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const preference = (await cookies()).get("admin_theme")?.value;
  return <AdminTheme initialTheme={preference === "dark" ? "dark" : "light"}>{children}</AdminTheme>;
}
