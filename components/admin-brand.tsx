"use client";

import Image from "next/image";
import { useState } from "react";

export type AdminIdentity = { name: string; logo: string | null };

export function AdminBrand({ name, logo }: AdminIdentity) {
  const [failedLogo, setFailedLogo] = useState<string | null>(null);
  return (
    <span className="brand">
      {logo && logo !== failedLogo ? (
        <Image src={logo} alt="" width={72} height={40} unoptimized onError={() => setFailedLogo(logo)} />
      ) : null}
      <span>{name}<small>Administração</small></span>
    </span>
  );
}
