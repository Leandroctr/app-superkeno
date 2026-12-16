"use client";

import Image from "next/image";
import Link from "next/link";
import { useState } from "react";
import type { getAdminBrand } from "@/lib/admin-brand.server";

export function AdminAppPreview({ brand }: { brand: Awaited<ReturnType<typeof getAdminBrand>> }) {
  const [failed, setFailed] = useState<Record<string, boolean>>({});
  const assets = [
    ["Logo", brand.logo],
    ["Favicon", brand.favicon],
    ["Ícone 192", brand.icon192],
    ["Ícone 512", brand.icon512],
    ["Splash", brand.splashImage],
  ] as const;
  const preview = [brand.splashImage, brand.logo, brand.icon192].find(url => url && !failed[url]);

  return (
    <article className="card span2 identity-tile">
      <div className="identity-device" aria-label={`Prévia de ${brand.name}`}>
        {preview && <Image src={preview} width={108} height={130} alt="" unoptimized onError={() => setFailed(previous => ({ ...previous, [preview]: true }))} />}
        <strong>{brand.name}</strong>
      </div>
      <div className="identity-detail">
        <h2>Identidade do app</h2>
        <p>{brand.name}</p>
        <ul className="asset-list">
          {assets.map(([label, url]) => (
            <li key={label}>
              {url && !failed[url] && <Image src={url} width={18} height={18} alt="" unoptimized onError={() => setFailed(previous => ({ ...previous, [url]: true }))} />}
              {label} · {url && !failed[url] ? "Configurado" : label === "Splash" && brand.splashConfigured ? "Legado configurado" : "Indisponível"}
            </li>
          ))}
        </ul>
        <Link className="primary" href="/admin/settings">Editar identidade</Link>
      </div>
    </article>
  );
}
