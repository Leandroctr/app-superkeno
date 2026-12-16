"use client";

import { useState } from "react";

export function AdminPushChart({ days }: { days: { label: string; count: number | null }[] | null }) {
  const [period, setPeriod] = useState("7");
  const visible = days?.slice(-Number(period));
  const max = Math.max(1, ...(visible?.map(day => day.count ?? 0) ?? []));
  return (
    <article className="card">
      <div className="card-heading">
        <div><h2>Evolução dos registros</h2><p>Registros diários de inscrição push</p></div>
        <label className="visually-hidden" htmlFor="admin-period">Período</label>
        <select id="admin-period" value={period} onChange={event => setPeriod(event.target.value)}>
          <option value="7">7 dias</option><option value="30">30 dias</option>
        </select>
      </div>
      {visible?.every(day => day.count !== null) ? (
        <ol className={period === "30" ? "bars dense" : "bars"}>
          {visible.map(({ label, count }) => (
            <li key={label} title={`${label}: ${count} registros`}>
              <div className="bar-stack"><meter min={0} max={max} value={count ?? 0} aria-label={`${label}: ${count} registros`} /></div>
              <span>{label}</span>
            </li>
          ))}
        </ol>
      ) : <p>Indisponível para este período.</p>}
    </article>
  );
}
