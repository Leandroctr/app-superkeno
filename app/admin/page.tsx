import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { AdminAppPreview } from "@/components/admin-app-preview";
import { AdminPushChart } from "@/components/admin-push-chart";
import { AdminPushForm } from "@/components/admin-push-form";
import { AdminShell } from "@/components/admin-shell";
import { getAdminBrand } from "@/lib/admin-brand.server";
import { getAdminPageRedirect, requireTenantAccess } from "@/lib/admin-identity.server";
import {
  getOneSignalCampaignReports,
  getOneSignalStock,
  type OneSignalMetricsConfig,
} from "@/lib/admin-onesignal.server";
import { getAdminPushOverview } from "@/lib/admin-push-overview.server";
import { appConfig } from "@/lib/app-config";
import { getAppSettings } from "@/lib/app-settings.server";
import { normalizeOneSignalId } from "@/lib/request-security";

export const dynamic = "force-dynamic";

const number = new Intl.NumberFormat("pt-BR");
const campaignStatus: Record<string, string> = { created: "A confirmar", sent: "Aceita", failed: "Falhou", pending: "Pendente", sending: "Enviando" };
const date = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short", timeZone: "America/Sao_Paulo" });
const percent = new Intl.NumberFormat("pt-BR", { style: "percent", maximumFractionDigits: 2 });
const formatNumber = (value: number | null) => value === null ? "Indisponível" : number.format(value);
type CampaignItems = Awaited<ReturnType<typeof getAdminPushOverview>>["campaigns"];
type CampaignReports = Awaited<ReturnType<typeof getOneSignalCampaignReports>>;

function sum(days: { count: number | null }[] | undefined) {
  if (!days?.length || days.some(day => day.count === null)) return null;
  return days.reduce((total, day) => total + (day.count ?? 0), 0);
}

function Campaigns({ items, reports }: { items: CampaignItems; reports?: CampaignReports }) {
  return items === null ? <p>Histórico indisponível.</p> : items.length === 0 ? <p>Nenhuma campanha registrada.</p> : (
    <ul className="campaigns">
      {items.map(item => {
        const report = reports?.get(item.id);
        const unverified = item.status === "sent" && !normalizeOneSignalId(item.onesignal_notification_id);
        return <li key={item.id}>
          <span className="campaign-icon" aria-hidden="true">↗</span>
          <span>
            <strong>{item.title}</strong>
            <small>{date.format(new Date(item.sent_at ?? item.created_at))} · {item.recipient_count === null ? "Destinatários indisponíveis" : `${number.format(item.recipient_count)} selecionados`}</small>
            {report ? (
              <small>OneSignal · Entregas: {formatNumber(report.delivered)} · Cliques: {formatNumber(report.clicks)} · CTR: {report.ctr === null ? "Indisponível" : percent.format(report.ctr)} · Consulta: {date.format(report.updatedAt)}</small>
            ) : reports && item.status === "sent" ? <small>Métricas OneSignal indisponíveis.</small> : null}
          </span>
          <span className={item.status === "sent" && !unverified ? "status sent" : item.status === "failed" ? "status failed" : "status"}>
            {unverified ? "Sem confirmação" : campaignStatus[item.status] ?? item.status}
          </span>
        </li>;
      })}
    </ul>
  );
}

async function CampaignReports({ config, items }: { config: OneSignalMetricsConfig; items: CampaignItems }) {
  const reports = await getOneSignalCampaignReports(config, items ?? []);
  return <Campaigns items={items} reports={reports} />;
}

function StockValue({ stock }: { stock: Awaited<ReturnType<typeof getOneSignalStock>> }) {
  return <>
    <p className="large-value">{formatNumber(stock?.active ?? null)}</p>
    <p>Fonte: OneSignal · Inscrições habilitadas a receber notificações Push. A cobertura inclui toda a marca.</p>
    {stock && <p>Consulta: {date.format(stock.updatedAt)}</p>}
  </>;
}

async function OneSignalStock({ config }: { config: OneSignalMetricsConfig }) {
  return <StockValue stock={await getOneSignalStock(config)} />;
}

export default async function AdminPage({ searchParams }: { searchParams: Promise<{ view?: string }> }) {
  const currentAdmin = await requireTenantAccess();
  if (!currentAdmin) redirect(await getAdminPageRedirect());

  const { view } = await searchParams;
  const settings = await getAppSettings();
  const oneSignalConfig = {
    tenant: settings.tenantDomain,
    publicUrl: appConfig.publicUrl,
    settingsAppId: settings.oneSignalAppId,
    deploymentAppId: appConfig.oneSignalAppId,
  };
  const oneSignalStock = (
    <Suspense fallback={<p>Consultando OneSignal…</p>}>
      <OneSignalStock config={oneSignalConfig} />
    </Suspense>
  );

  if (view === "vip") {
    return (
      <AdminShell section="vip" title="Clube VIP" description="Oferta de notificações no onboarding da marca.">
        <div className="panel-grid">
          <article className="card"><h2>Oferta do Clube VIP</h2><p>Configuração de notificações: {settings.notificationsEnabled ? "habilitada" : "desabilitada"}.</p><Link className="subtle-link" href="/admin/settings">Abrir configurações</Link></article>
          <article className="card"><h2>Inscrições Push ativas</h2>{oneSignalStock}<p>Taxa de adesão ao Clube VIP indisponível.</p></article>
        </div>
      </AdminShell>
    );
  }

  const notifications = view === "notifications";
  const overview = await getAdminPushOverview(settings.tenantDomain, !notifications, settings);
  const brand = await getAdminBrand();
  if (notifications) {
    return (
      <AdminShell section="notifications" title="Notificações" description="Acompanhe e envie campanhas de push da marca.">
        <div className="panel-grid">
          <article className="card">
            <h2>Histórico de campanhas</h2>
            <p>OneSignal · Campanhas via API criadas nos últimos 30 dias. CTR usa entregas aos serviços de push.</p>
            <Suspense fallback={<Campaigns items={overview.campaigns} />}>
              <CampaignReports config={oneSignalConfig} items={overview.campaigns} />
            </Suspense>
          </article>
          <article className="card" id="nova-campanha"><h2>Nova campanha</h2><p>Revise a marca e o destino antes de confirmar.</p><AdminPushForm brand={brand} estimate={overview.estimate} /></article>
        </div>
      </AdminShell>
    );
  }

  const metrics = [
    ["Inscrições registradas", overview.total, "Total de registros de push"],
    ["Novos registros hoje", sum(overview.series?.slice(-1)), "Primeiros registros no dia"],
    ["Novos registros em 7 dias", sum(overview.series?.slice(-7)), "Primeiros registros no período"],
    ["Novos registros em 30 dias", sum(overview.series ?? undefined), "Primeiros registros no período"],
  ] as const;

  return (
    <AdminShell section="dashboard" title={brand.name} description={brand.domain || "Visão geral"}>
      <section className="bento" aria-label="Visão geral do aplicativo">
        <AdminAppPreview brand={brand} />
        <div className="stats span2" aria-label="Resumo de inscrições">
          {metrics.map(([label, value, detail]) => (
            <article className="card metric" key={label}>
              <span>{label}</span>
              <strong className={value === null ? "unavailable" : undefined}>{formatNumber(value)}</strong>
              <small>{detail}</small>
            </article>
          ))}
        </div>
        <div className="span2"><AdminPushChart days={overview.series} /></div>
        <article className="card span2">
          <h2>Push rápido</h2>
          <p>Destino: {brand.name}</p>
          <details className="quick-push">
            <summary>Preparar campanha</summary>
            <AdminPushForm brand={brand} estimate={overview.estimate} />
          </details>
        </article>
        <article className="card span2"><h2>Campanhas recentes</h2><p>Histórico de notificações</p><Campaigns items={overview.campaigns?.slice(0, 3) ?? null} /><Link className="subtle-link" href="/admin?view=notifications">Ver notificações →</Link></article>
        <article className="card"><h2>Sincronizações recentes</h2><p className="large-value">{formatNumber(overview.synced)}</p><p>Registros com última sincronização nas últimas 24 horas.</p></article>
        <article className="card"><h2>Inscrições Push ativas</h2>{oneSignalStock}</article>
      </section>
    </AdminShell>
  );
}
